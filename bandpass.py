#!/usr/bin/env python3
"""Stream a mono signal through a cascaded realtime bandpass filter."""


import argparse
import math
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
LIB_ROOT = ROOT / "lib"
for _p in reversed((LIB_ROOT, ROOT)):
    if str(_p) not in sys.path:
        sys.path.insert(0, str(_p))

from lib.bootstrap import finite_float, maybe_reexec_venv

maybe_reexec_venv(__file__)

from lib.signal_stream import add_raw_input_args, stream_command


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        allow_abbrev=False,
        description="Apply a realtime bandpass to an MSIG1 float32 mono stream."
    )
    p.add_argument(
        "low_pos",
        nargs="?",
        type=finite_float,
        default=None,
        help="Low cutoff in Hz (positional shorthand).",
    )
    p.add_argument(
        "high_pos",
        nargs="?",
        type=finite_float,
        default=None,
        help="High cutoff in Hz (positional shorthand).",
    )
    p.add_argument(
        "--low",
        type=finite_float,
        default=None,
        help="Low cutoff in Hz (default: 0.8).",
    )
    p.add_argument(
        "--high",
        type=finite_float,
        default=None,
        help="High cutoff in Hz (default: 3.0).",
    )
    p.add_argument(
        "--chunk-bytes",
        type=int,
        default=16384,
        help="Read size in bytes (default: 16384).",
    )
    add_raw_input_args(p)
    p.add_argument("--raw-output", action="store_true", help="Write headerless little-endian float32 mono samples.")
    return p


@stream_command
def main() -> int:
    args = build_parser().parse_args()

    from lib.dsp import CascadedBandpass
    from lib.signal_stream import (
        FloatSignalReader,
        FloatSignalWriter,
        StreamFormatError,
        install_sigpipe_default,
    )

    install_sigpipe_default()

    low = args.low if args.low is not None else (args.low_pos if args.low_pos is not None else 0.8)
    high = args.high if args.high is not None else (args.high_pos if args.high_pos is not None else 3.0)
    if low <= 0 or high <= low:
        print("error: require 0 < --low < --high", file=sys.stderr)
        return 2
    if args.chunk_bytes < 4:
        print("error: --chunk-bytes must be >= 4", file=sys.stderr)
        return 2

    try:
        reader = FloatSignalReader.from_stdin(raw=args.raw_input, sample_rate=args.rate)
    except EOFError:
        return 0
    except StreamFormatError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2

    nyquist = 0.5 * reader.sample_rate
    if high >= nyquist:
        if low < nyquist:
            print(f"bandpass: limiting high cutoff {high:g} Hz to below Nyquist ({nyquist:g} Hz)", file=sys.stderr)
        high = math.nextafter(nyquist, 0.0)
    if high <= low:
        print(
            f"error: --low must be below Nyquist ({nyquist:.3f} Hz at {reader.sample_rate:.1f} Hz)",
            file=sys.stderr,
        )
        return 2

    filt = CascadedBandpass(reader.sample_rate, low, high)
    writer = FloatSignalWriter.to_stdout(sample_rate=reader.sample_rate, raw=args.raw_output)

    try:
        for chunk in reader.iter_chunks(chunk_bytes=args.chunk_bytes):
            out = filt.process(chunk)
            writer.write(out)
            writer.flush()
    except BrokenPipeError:
        return 0

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
