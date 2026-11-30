#!/usr/bin/env python3
"""Drive the built-in Caps Lock LED from pulses or an MSIG1 signal."""

import argparse
import math
import signal
import sys
import time

from lib.bootstrap import finite_float, maybe_reexec_venv

maybe_reexec_venv(__file__)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        allow_abbrev=False,
        description="Set or pulse the Caps Lock LED, or light it when MSIG1 signal strength crosses a threshold."
    )
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--set", type=int, choices=(0, 1), help="Set the LED to 0 (off) or 1 (on) and exit.")
    mode.add_argument("--pulse", type=int, help="Ignore stdin and blink the LED N times.")
    parser.add_argument("--on-time", type=finite_float, default=0.2, help="Seconds on per pulse (default: 0.2).")
    parser.add_argument("--off-time", type=finite_float, default=0.2, help="Seconds between pulses (default: 0.2).")
    parser.add_argument("--send-hz", type=finite_float, default=50.0, help="Signal windows per second (default: 50).")
    parser.add_argument("--gain", type=finite_float, default=1.0, help="Scale the input RMS (default: 1).")
    parser.add_argument("--threshold", type=finite_float, default=0.1, help="RMS after gain that lights the LED (default: 0.1).")
    parser.add_argument("--raw-input", action="store_true", help="Read raw little-endian float32 input (requires --rate).")
    parser.add_argument("--rate", type=finite_float, help="Sample rate in Hz for raw input.")
    args = parser.parse_args()
    if args.pulse is not None and args.pulse < 0:
        parser.error("--pulse must be >= 0")
    if min(args.on_time, args.off_time, args.gain) < 0:
        parser.error("--on-time, --off-time, and --gain must be >= 0")
    if not 10 <= args.send_hz <= 200:
        parser.error("--send-hz must be between 10 and 200 Hz")
    if not 0 < args.threshold <= 1:
        parser.error("--threshold must be in (0, 1]")
    if args.rate is not None and args.rate <= 0:
        parser.error("--rate must be > 0")
    if args.raw_input and args.rate is None:
        parser.error("--raw-input requires --rate")
    return args


def main() -> int:
    args = parse_args()
    from lib.capslock import CapsLockLightController
    from lib.signal_stream import FloatSignalReader, StreamFormatError, is_tty_stdin

    def stop(_sig, _frame):
        # Interrupt a blocked stdin read so the original LED state is restored.
        raise KeyboardInterrupt

    previous = {sig: signal.signal(sig, stop) for sig in (signal.SIGINT, signal.SIGTERM)}
    try:
        if args.pulse == 0:
            return 0
        reader = None
        if args.set is None and args.pulse is None:
            if is_tty_stdin():
                raise ValueError("expects an MSIG1 stream on stdin, or use --set or --pulse")
            try:
                reader = FloatSignalReader.from_stdin(raw=args.raw_input, sample_rate=args.rate)
            except EOFError:
                return 0
            if not math.isfinite(reader.sample_rate) or reader.sample_rate <= 0:
                raise ValueError("input sample rate must be finite and > 0")
        with CapsLockLightController.open() as led:
            if args.set is not None:
                led.set(bool(args.set))
                return 0
            original = led.get()
            try:
                if args.pulse is not None:
                    # Start from off so an already-lit LED can still blink.
                    if original:
                        led.set(False)
                        time.sleep(args.off_time)
                    for i in range(args.pulse):
                        led.set(True)
                        time.sleep(args.on_time)
                        led.set(False)
                        if i < args.pulse - 1 or original:
                            time.sleep(args.off_time)
                else:
                    state = original
                    deadline = time.monotonic()
                    for rms, duration in reader.iter_rms(args.send_hz):
                        # Pace unbuffered generators and files as well as live sensors.
                        deadline = max(deadline, time.monotonic()) + duration
                        lit = rms * args.gain >= args.threshold
                        if lit != state:
                            led.set(lit)
                            state = lit
                        time.sleep(max(0.0, deadline - time.monotonic()))
            finally:
                if led.get() != original:
                    led.set(original)
        return 0
    except StreamFormatError as exc:
        print(f"{sys.argv[0].split('/')[-1]}: {exc}", file=sys.stderr)
        return 2
    except KeyboardInterrupt:
        return 0
    except (AttributeError, OSError, RuntimeError, ValueError) as exc:
        print(f"capslock-light: {exc}", file=sys.stderr)
        return 1
    finally:
        for sig, handler in previous.items():
            signal.signal(sig, handler)


if __name__ == "__main__":
    raise SystemExit(main())
