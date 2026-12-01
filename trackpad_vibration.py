#!/usr/bin/env python3
"""Drive Force Touch trackpad vibration from pulses or an MSIG1 signal."""

import argparse
import math
import signal
import sys
import time
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent
LIB_ROOT = REPO_ROOT / "lib"
for _p in reversed((LIB_ROOT, REPO_ROOT)):
    if str(_p) not in sys.path:
        sys.path.insert(0, str(_p))

from lib.bootstrap import finite_float, maybe_reexec_venv

maybe_reexec_venv(__file__)


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        allow_abbrev=False,
        description="Map MSIG1 pitch and strength to Force Touch trackpad vibration, or pulse without stdin."
    )
    parser.add_argument("--pulse", type=int, help="Ignore stdin and vibrate N times.")
    parser.add_argument("--on-time", type=finite_float, default=0.2, help="Seconds on per pulse (default: 0.2).")
    parser.add_argument("--off-time", type=finite_float, default=0.2, help="Seconds between pulses (default: 0.2).")
    parser.add_argument("--frequency", type=finite_float, help="Frequency for standalone pulses, 100..4000 Hz (default: 200).")
    parser.add_argument("--level", type=finite_float, default=1.0, help="Maximum vibration strength, 0..1 (default: 1).")
    parser.add_argument("--gain", type=finite_float, default=1.0, help="Input RMS gain before clipping to 0..1 (default: 1).")
    parser.add_argument("--send-hz", type=finite_float, help="Vibration updates per second, 10..200 (default: 100 for streams, 50 for pulses).")
    parser.add_argument("--raw-input", action="store_true", help="Read raw little-endian float32 input (requires --rate).")
    parser.add_argument("--rate", type=finite_float, help="Sample rate in Hz for raw input.")
    from lib.signal_stream import add_output_mapping, swapped_output_mapping
    targets = ("frequency", "level")
    add_output_mapping(parser, targets)
    args = parser.parse_args(argv)
    args.swap = swapped_output_mapping(parser, args, targets)
    if args.pulse is not None and (args.pitch or args.volume):
        parser.error("--pitch and --volume select mappings for piped input")
    if args.pulse is not None and args.pulse < 0:
        parser.error("--pulse must be >= 0")
    if args.on_time < 0 or args.off_time < 0:
        parser.error("--on-time and --off-time must be >= 0")
    if args.frequency is not None and args.pulse is None:
        parser.error("--frequency is for --pulse; piped input supplies the pitch")
    if args.frequency is None:
        args.frequency = 200.0
    if not 100 <= args.frequency <= 4000:
        parser.error("--frequency must be between 100 and 4000 Hz")
    if not 0 <= args.level <= 1:
        parser.error("--level must be between 0 and 1")
    if args.gain < 0:
        parser.error("--gain must be >= 0")
    if args.send_hz is None:
        args.send_hz = 100.0 if args.pulse is None else 50.0
    if not 10 <= args.send_hz <= 200:
        parser.error("--send-hz must be between 10 and 200 Hz")
    if args.rate is not None and args.rate <= 0:
        parser.error("--rate must be > 0")
    if args.raw_input and args.rate is None:
        parser.error("--raw-input requires --rate")
    return args


def play_for(output, step: float, frequency: float, level: float, duration: float, deadline: float) -> float:
    """Send bounded bursts on the sample clock, including for unpaced files."""
    # Keep the sample clock across writes. Rebasing every frame adds analysis and
    # scheduler jitter to every period until the pipe holds old touches.
    while duration > 1e-9:
        seconds = min(step, duration)
        output.write([frequency, level, seconds])
        deadline += seconds
        time.sleep(max(0.0, deadline - time.monotonic()))
        duration -= seconds
    return deadline


def play_stream(output, args, reader, deadline):
    import numpy as np
    from lib.pitch import DominantPitch

    # At the actuator's 100 Hz lower limit the window still covers 2.5 cycles.
    pitch = DominantPitch(reader.sample_rate, window_seconds=0.025)
    frame_size = max(1, round(reader.sample_rate / args.send_hz))
    period = frame_size / reader.sample_rate
    # Fractional samples per update round to one whole frame, not one normal
    # burst plus a second tiny hardware write. Slow sensor samples span bursts.
    step = min(0.1, period) if reader.sample_rate >= args.send_hz else 1 / args.send_hz
    frames = reader.iter_frames(frame_size)
    started = False
    while True:
        before_read = time.monotonic()
        frame = next(frames, None)
        if frame is None:
            break
        ready = time.monotonic()
        if ready - before_read >= period and ready > deadline:
            # A paused sensor can resume minutes later. Its first new
            # sample spans the next period on the actuator.
            deadline = ready
        measured = pitch.update(frame)
        # A DC pulse has strength but no pitch. Give it a tactile
        # carrier; clamp measured pitches to the actuator's range.
        frequency = 200.0 if measured is None else max(100.0, min(4000.0, measured))
        duration = len(frame) / reader.sample_rate
        rms = float(np.sqrt(np.mean(frame.astype(np.float64) ** 2)))
        loudness = min(1.0, rms * args.gain)
        level = loudness * args.level
        if args.swap:
            # Map equally spaced octaves to equally spaced strength levels.
            level = args.level * math.log(frequency / 100, 40) if loudness else 0.0
            frequency = 100 * 40 ** loudness
        if deadline + duration <= ready:
            if not started and level:
                # Preserve the first attack of a file even if opening
                # the actuator took longer than its first frame.
                deadline = ready
            else:
                # Startup silence and frames made obsolete by an OS
                # stall already elapsed. Do not replay them as a queue.
                deadline += duration
                continue
        started = started or level > 0
        deadline = play_for(output, step, frequency, level, duration, deadline)


def main() -> int:
    args = parse_args()
    from lib.signal_stream import FloatSignalReader, StreamFormatError, is_tty_stdin
    from lib.output_bus import Output

    def stop(_sig, _frame):
        # Raising also interrupts a blocked stdin read, so the actuator is closed.
        raise KeyboardInterrupt

    previous = {sig: signal.signal(sig, stop) for sig in (signal.SIGINT, signal.SIGTERM)}
    try:
        if args.pulse == 0:
            return 0
        reader = None
        if args.pulse is None:
            if is_tty_stdin():
                raise ValueError("expects an MSIG1 stream on stdin, or use --pulse N")
            try:
                reader = FloatSignalReader.from_stdin(raw=args.raw_input, sample_rate=args.rate)
            except EOFError:
                return 0
            if not math.isfinite(reader.sample_rate) or reader.sample_rate <= 0:
                raise ValueError("input sample rate must be finite and > 0")
        deadline = time.monotonic()
        with Output("trackpad-vibration") as output:
            if args.pulse is not None:
                deadline = time.monotonic()
                for i in range(args.pulse):
                    deadline = play_for(output, 1 / args.send_hz, args.frequency, args.level, args.on_time, deadline)
                    if i < args.pulse - 1:
                        time.sleep(args.off_time)
                        deadline = time.monotonic()
            else:
                play_stream(output, args, reader, deadline)
        return 0
    except StreamFormatError as exc:
        print(f"{sys.argv[0].split('/')[-1]}: {exc}", file=sys.stderr)
        return 2
    except KeyboardInterrupt:
        return 0
    except (RuntimeError, ValueError, OSError) as exc:
        print(f"trackpad-vibration: {exc}", file=sys.stderr)
        return 1
    finally:
        for sig, handler in previous.items():
            signal.signal(sig, handler)


if __name__ == "__main__":
    raise SystemExit(main())
