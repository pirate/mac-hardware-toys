#!/usr/bin/env python3
"""Scale stream amplitude by a constant gain factor."""


import argparse
import sys
from pathlib import Path

import numpy as np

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
        description="Multiply an MSIG1 float32 mono stream by a scalar gain."
    )
    p.add_argument("gain", type=finite_float, help="Amplitude multiplier.")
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

    from lib.signal_stream import (
        FloatSignalReader,
        FloatSignalWriter,
        StreamFormatError,
        install_sigpipe_default,
    )

    install_sigpipe_default()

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

    writer = FloatSignalWriter.to_stdout(sample_rate=reader.sample_rate, raw=args.raw_output)
    gain = np.float32(args.gain)

    try:
        for chunk in reader.iter_chunks(chunk_bytes=args.chunk_bytes):
            writer.write(np.asarray(chunk, dtype=np.float32) * gain)
            writer.flush()
    except BrokenPipeError:
        return 0

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
