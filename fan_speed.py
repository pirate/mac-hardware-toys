#!/usr/bin/env python3
"""Drive Mac fan speeds from an incoming MSIG1 signal."""


import argparse
import math
import os
import signal
import sys
import time
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent
LIB_ROOT = REPO_ROOT / "lib"
for _p in reversed((LIB_ROOT, REPO_ROOT)):
    if str(_p) not in sys.path:
        sys.path.insert(0, str(_p))

from lib.bootstrap import finite_float, maybe_reexec_venv, require_root

maybe_reexec_venv(__file__)

from lib.signal_stream import stream_command, add_raw_input_args


class BeatFollower:
    """Beat-friendly envelope follower with baseline subtraction and AGC."""

    def __init__(
        self,
        sample_rate: float,
        *,
        attack_ms: float,
        release_ms: float,
        baseline_ms: float,
        decay_per_s: float,
        gain: float,
    ) -> None:
        self.fs = max(1.0, float(sample_rate))
        self.attack_s = max(1e-4, float(attack_ms) / 1000.0)
        self.release_s = max(1e-4, float(release_ms) / 1000.0)
        self.baseline_s = max(1e-3, float(baseline_ms) / 1000.0)
        self.decay_per_s = max(0.1, float(decay_per_s))
        self.gain = max(0.0, float(gain))

        self.fast_env = 0.0
        self.slow_env = 0.0
        self.agc_peak = 1e-6
        self.out = 0.0

    @staticmethod
    def _lpf(prev: float, x: float, dt: float, tau: float) -> float:
        a = math.exp(-max(0.0, dt) / max(1e-6, tau))
        return a * prev + (1.0 - a) * x

    def update(self, sample: float, dt: float) -> float:
        x = abs(float(sample))
        tau = self.attack_s if x > self.fast_env else self.release_s
        self.fast_env = self._lpf(self.fast_env, x, dt, tau)
        self.slow_env = self._lpf(self.slow_env, self.fast_env, dt, self.baseline_s)

        onset = max(0.0, self.fast_env - self.slow_env)

        if onset > self.agc_peak:
            self.agc_peak += 0.08 * (onset - self.agc_peak)
        else:
            self.agc_peak += 0.002 * (onset - self.agc_peak)

        norm = onset / max(1e-7, self.agc_peak)
        norm = max(0.0, min(1.0, norm * self.gain))

        decay = math.exp(-self.decay_per_s * max(0.0, dt))
        self.out = max(norm, self.out * decay)
        return self.out


class LevelFollower:
    """Smoothed absolute-level follower for direct amplitude mapping."""

    def __init__(self, *, attack_ms: float, release_ms: float, gain: float) -> None:
        self.attack_s = max(1e-4, float(attack_ms) / 1000.0)
        self.release_s = max(1e-4, float(release_ms) / 1000.0)
        self.gain = max(0.0, float(gain))
        self.env = 0.0
        self.noise = 0.0
        self.excess_peak = 0.02
        self.out = 0.0
        # Let noise floor rise very slowly so sustained loud sections keep driving.
        self.noise_rise_s = 24.0
        self.noise_fall_s = 1.2
        self.excess_peak_decay_s = 2.6
        self.min_excess = 0.0012

    @staticmethod
    def _lpf(prev: float, x: float, dt: float, tau: float) -> float:
        a = math.exp(-max(0.0, dt) / max(1e-6, tau))
        return a * prev + (1.0 - a) * x

    def update(self, sample: float, dt: float) -> float:
        x = abs(float(sample))
        tau = self.attack_s if x > self.env else self.release_s
        self.env = self._lpf(self.env, x, dt, tau)
        noise_tau = self.noise_rise_s if self.env > self.noise else self.noise_fall_s
        self.noise = self._lpf(self.noise, self.env, dt, noise_tau)

        # Persistent loudness above ambient floor (not just rising transients).
        gate = max(0.00025, self.noise * 1.02)
        excess = max(0.0, self.env - gate)
        peak_decay = math.exp(-max(0.0, dt) / max(1e-6, self.excess_peak_decay_s))
        self.excess_peak = max(excess, self.excess_peak * peak_decay)
        ref = max(self.min_excess, self.excess_peak)
        norm = clamp01(excess / ref)
        target = clamp01((norm ** 0.65) * self.gain * 1.6)
        out_tau = 0.05 if target > self.out else 0.30
        self.out = self._lpf(self.out, target, dt, out_tau)
        if self.out < 0.0015:
            return 0.0
        return self.out


def clamp01(value: float) -> float:
    return max(0.0, min(1.0, float(value)))


MAX_SEND_HZ = 4.0

APPLESMC_SUDO_ARGS = {
    "sudo_calls": (
        ("IOKit", "IOServiceOpen"),
        ("IOKit", "IOConnectCallStructMethod"),
    ),
}


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        allow_abbrev=False,
        description="Read MSIG1 mono signal and modulate left/right fan speed."
    )
    parser.add_argument(
        "--send-hz",
        type=finite_float,
        default=MAX_SEND_HZ,
        help=f"Maximum fan target update rate in Hz (capped at {MAX_SEND_HZ:.0f}).",
    )
    parser.add_argument(
        "--min-rpm",
        type=finite_float,
        default=None,
        help="Lower RPM bound used for pulsing (auto from hardware by default).",
    )
    parser.add_argument(
        "--max-rpm",
        type=finite_float,
        default=None,
        help="Upper RPM bound used for pulsing (auto from hardware by default).",
    )
    parser.add_argument(
        "--min-frac",
        type=finite_float,
        default=0.0,
        help=(
            "Lower bound as fraction of hardware span (0..1) when --min-rpm is not set "
            "(default: 0.0)."
        ),
    )
    parser.add_argument(
        "--max-frac",
        type=finite_float,
        default=1.0,
        help=(
            "Upper bound as fraction of hardware span (0..1) when --max-rpm is not set "
            "(default: 1.0)."
        ),
    )
    parser.add_argument(
        "--pulse-depth",
        type=finite_float,
        default=0.2,
        help="Inactive side pulse ratio while alternating (0..1, default: 0.2).",
    )
    parser.set_defaults(couple=True)
    parser.add_argument(
        "--couple",
        dest="couple",
        action="store_true",
        help="Drive both fans identically (default).",
    )
    parser.add_argument(
        "--alternate",
        dest="couple",
        action="store_false",
        help="Alternate left/right pulses on detected beats.",
    )
    parser.add_argument(
        "--input-map",
        choices=("auto", "direct", "beat"),
        default="auto",
        help=(
            "How input samples map to fan target: auto=direct when coupled, beat when alternating. "
            "direct uses smoothed absolute level; beat uses onset-following envelope (default: auto)."
        ),
    )
    parser.add_argument(
        "--beat-threshold",
        type=finite_float,
        default=0.58,
        help="Envelope threshold (0..1) for beat-triggered side switching.",
    )
    parser.add_argument(
        "--beat-hold-ms",
        type=finite_float,
        default=180.0,
        help="Minimum milliseconds between side switches.",
    )
    parser.add_argument(
        "--gain",
        type=finite_float,
        default=1.4,
        help="Post-normalization gain (default: 1.4).",
    )
    parser.add_argument(
        "--attack-ms",
        type=finite_float,
        default=15.0,
        help="Envelope attack time in ms (default: 15).",
    )
    parser.add_argument(
        "--release-ms",
        type=finite_float,
        default=650.0,
        help="Envelope release time in ms (default: 650).",
    )
    parser.add_argument(
        "--baseline-ms",
        type=finite_float,
        default=1200.0,
        help="Moving baseline time in ms (default: 1200).",
    )
    parser.add_argument(
        "--decay-per-s",
        type=finite_float,
        default=2.0,
        help="Output decay constant per second (default: 2.0).",
    )
    parser.add_argument(
        "--no-restore",
        action="store_true",
        help="Do not restore automatic fan control on exit.",
    )
    parser.add_argument(
        "--debug",
        action="store_true",
        help="Print live stats to stderr (input/send rates, env, left/right RPM).",
    )
    add_raw_input_args(parser)
    return parser.parse_args()


@stream_command
def main() -> int:
    args = parse_args()
    if args.send_hz <= 0:
        raise SystemExit("--send-hz must be > 0")
    if args.send_hz > MAX_SEND_HZ:
        raise SystemExit(f"--send-hz must be <= {MAX_SEND_HZ:.0f} for fan safety")
    if args.attack_ms <= 0 or args.release_ms <= 0 or args.baseline_ms <= 0:
        raise SystemExit("--attack-ms, --release-ms, and --baseline-ms must be > 0")
    if args.beat_hold_ms < 0:
        raise SystemExit("--beat-hold-ms must be >= 0")

    from lib.hardware import FanSpeedController
    from lib.signal_stream import FloatSignalReader, is_tty_stdin

    if is_tty_stdin():
        raise SystemExit("fan-speed expects an MSIG1 stream on stdin")

    # sudo re-execs this command with the same stdin file descriptor. Reading
    # the header before re-exec would discard Python's buffered input.
    if args.raw_input and (args.rate is None or args.rate <= 0):
        raise SystemExit("--raw-input requires --rate with a positive sample rate")
    controller = FanSpeedController()
    if not controller.available:
        diag = controller.diagnostic
        if os.geteuid() != 0 and (
            diag.startswith("IOServiceOpen kr=") or diag.startswith("AppleSMC kr=")
        ):
            require_root(__file__, **APPLESMC_SUDO_ARGS)
        raise SystemExit(
            f"fan-speed control unavailable ({diag}; run as root on Apple Silicon)"
        )
    if controller.backend == "applesmc-iokit" and os.geteuid() != 0:
        require_root(__file__, **APPLESMC_SUDO_ARGS)

    limits = controller.limits()
    if limits is None:
        raise SystemExit("fan-speed could not read fan RPM limits")
    (left_lo, left_hi), (right_lo, right_hi) = limits

    hardware_floor = max(left_lo, right_lo)
    hardware_ceil = min(left_hi, right_hi)
    if hardware_ceil < hardware_floor:
        hardware_floor, hardware_ceil = hardware_ceil, hardware_floor

    span = max(0.0, hardware_ceil - hardware_floor)
    floor_rpm = hardware_floor + clamp01(args.min_frac) * span
    ceil_rpm = hardware_floor + clamp01(args.max_frac) * span

    if args.min_rpm is not None:
        floor_rpm = float(args.min_rpm)
    if args.max_rpm is not None:
        ceil_rpm = float(args.max_rpm)

    floor_rpm = max(hardware_floor, min(hardware_ceil, floor_rpm))
    ceil_rpm = max(hardware_floor, min(hardware_ceil, ceil_rpm))
    if ceil_rpm < floor_rpm:
        floor_rpm, ceil_rpm = ceil_rpm, floor_rpm

    pulse_depth = clamp01(args.pulse_depth)
    beat_threshold = clamp01(args.beat_threshold)
    map_mode = args.input_map
    if map_mode == "auto":
        map_mode = "direct" if args.couple else "beat"

    attempted_write = False

    try:
        reader = FloatSignalReader.from_stdin(raw=args.raw_input, sample_rate=args.rate)
    except EOFError:
        return 0

    follower = BeatFollower(
        sample_rate=float(reader.sample_rate),
        attack_ms=float(args.attack_ms),
        release_ms=float(args.release_ms),
        baseline_ms=float(args.baseline_ms),
        decay_per_s=float(args.decay_per_s),
        gain=float(args.gain),
    )
    level_follower = LevelFollower(
        attack_ms=float(args.attack_ms),
        release_ms=float(args.release_ms),
        gain=float(args.gain),
    )

    running = True
    send_dt = 1.0 / float(args.send_hz)
    dt = 1.0 / float(reader.sample_rate)
    signal_clock = 0.0
    next_send_wall = time.monotonic()
    hold_s = max(0.0, float(args.beat_hold_ms) / 1000.0)

    active_side = 0
    gate_armed = True
    last_switch = -1e9

    sends = 0
    sample_count = 0
    last_debug = time.monotonic()
    last_env = 0.0
    last_raw_env = 0.0
    last_noise = 0.0
    last_peak = 0.0
    direct_hold_env = 0.0
    direct_hold_tau = 1.2
    last_target_l = floor_rpm
    last_target_r = floor_rpm

    def _stop(_sig: int, _frame: object) -> None:
        raise KeyboardInterrupt

    signal.signal(signal.SIGINT, _stop)
    signal.signal(signal.SIGTERM, _stop)

    if args.debug:
        print(
            (
                f"[fan] limits left={left_lo:.0f}-{left_hi:.0f} right={right_lo:.0f}-{right_hi:.0f} "
                f"effective={floor_rpm:.0f}-{ceil_rpm:.0f}"
            ),
            file=sys.stderr,
            flush=True,
        )

    try:
        chunk_bytes = max(16, int(reader.sample_rate / max(1.0, args.send_hz)) * 4)
        for chunk in reader.iter_chunks(chunk_bytes=chunk_bytes):
            if not running:
                break
            for sample in chunk:
                sample_count += 1
                raw = float(sample)
                signal_clock += dt

                if map_mode == "direct":
                    env = level_follower.update(raw, dt)
                    hold_decay = math.exp(-max(0.0, dt) / max(1e-6, direct_hold_tau))
                    direct_hold_env = max(env, direct_hold_env * hold_decay)
                    env = direct_hold_env
                    last_raw_env = level_follower.env
                    last_noise = level_follower.noise
                    last_peak = level_follower.excess_peak
                else:
                    env = follower.update(raw, dt)
                last_env = env

                if not args.couple:
                    if env < beat_threshold * 0.55:
                        gate_armed = True
                    if gate_armed and env >= beat_threshold and (signal_clock - last_switch) >= hold_s:
                        active_side = 1 - active_side
                        gate_armed = False
                        last_switch = signal_clock

                if args.couple:
                    left_env = env
                    right_env = env
                elif active_side == 0:
                    left_env = env
                    right_env = env * pulse_depth
                else:
                    left_env = env * pulse_depth
                    right_env = env

                span = max(0.0, ceil_rpm - floor_rpm)
                target_left = floor_rpm + left_env * span
                target_right = floor_rpm + right_env * span
                last_target_l = target_left
                last_target_r = target_right

            now = time.monotonic()
            if now >= next_send_wall:
                attempted_write = True
                if not controller.set(last_target_l, last_target_r):
                    raise RuntimeError(
                        f"failed writing fan speed via backend ({controller.diagnostic})"
                    )
                sends += 1
                next_send_wall = now + send_dt

            if args.debug:
                now = time.monotonic()
                span = now - last_debug
                if span >= 1.0:
                    in_hz = sample_count / max(1e-6, span)
                    send_hz = sends / max(1e-6, span)
                    side = "L" if active_side == 0 else "R"
                    print(
                        (
                            f"[fan] backend={controller.backend} in_hz~{in_hz:.0f} "
                            f"send_hz~{send_hz:.1f} mode={map_mode} env={last_env:.3f} "
                            f"raw={last_raw_env:.3f} noise={last_noise:.3f} peak={last_peak:.3f} "
                            f"L={last_target_l:.0f} R={last_target_r:.0f} side={side}"
                        ),
                        file=sys.stderr,
                        flush=True,
                    )
                    sample_count = 0
                    sends = 0
                    last_debug = now
    except RuntimeError as exc:
        msg = str(exc)
        if os.geteuid() != 0 and "AppleSMC kr=" in msg:
            require_root(__file__, **APPLESMC_SUDO_ARGS)
        print(f"fan-speed: {exc}", file=sys.stderr)
        return 1
    finally:
        # A failed write can already have switched one fan to manual mode.
        if attempted_write and not args.no_restore and not controller.restore_auto():
            raise SystemExit(f"fan-speed: failed to restore automatic control ({controller.diagnostic})")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
