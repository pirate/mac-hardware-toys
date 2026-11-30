"""Shared pulse and signal controls for discrete LEDs."""

import math
import signal
import sys
import time

from .bootstrap import finite_float
from .signal_stream import FloatSignalReader, StreamFormatError, is_tty_stdin


def parse_led_args(parser):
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


def run_led_output(name, args, open_led, *, on, off):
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
        with open_led() as led:
            if args.set is not None:
                led.set(args.set)
                return 0
            original = led.get()
            try:
                if args.pulse is not None:
                    # Start from off so an already-lit LED can still blink.
                    if original != off:
                        led.set(off)
                        time.sleep(args.off_time)
                    for i in range(args.pulse):
                        led.set(on)
                        time.sleep(args.on_time)
                        led.set(off)
                        if i < args.pulse - 1 or original != off:
                            time.sleep(args.off_time)
                else:
                    state = original
                    deadline = time.monotonic()
                    for rms, duration in reader.iter_rms(args.send_hz):
                        # Pace unbuffered generators and files as well as live sensors.
                        deadline = max(deadline, time.monotonic()) + duration
                        lit = on if rms * args.gain >= args.threshold else off
                        if lit != state:
                            led.set(lit)
                            state = lit
                        time.sleep(max(0.0, deadline - time.monotonic()))
            finally:
                if led.get() != original:
                    led.set(original)
        return 0
    except StreamFormatError as exc:
        print(f"{name}: {exc}", file=sys.stderr)
        return 2
    except KeyboardInterrupt:
        return 0
    except (AttributeError, OSError, RuntimeError, ValueError) as exc:
        print(f"{name}: {exc}", file=sys.stderr)
        return 1
    finally:
        for sig, handler in previous.items():
            signal.signal(sig, handler)
