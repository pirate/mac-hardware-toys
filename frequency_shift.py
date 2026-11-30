#!/usr/bin/env python3
"""Realtime best-effort frequency scaling for mono streamed data."""


import argparse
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
        description=(
            "Scale frequencies in an MSIG1 float32 mono stream by a factor "
            "(best-effort chunk-local algorithm)."
        )
    )
    p.add_argument("factor", type=finite_float, help="Frequency multiplier (> 0).")
    p.add_argument(
        "--chunk-bytes",
        type=int,
        default=None,
        help="Processing window in bytes (default: about 40 ms).",
    )
    add_raw_input_args(p)
    p.add_argument("--raw-output", action="store_true", help="Write headerless little-endian float32 mono samples.")
    return p


@stream_command
def main() -> int:
    args = build_parser().parse_args()

    from lib.dsp import ChunkFrequencyScaler
    from lib.signal_stream import (
        FloatSignalReader,
        FloatSignalWriter,
        StreamFormatError,
        install_sigpipe_default,
    )

    install_sigpipe_default()

    if args.factor <= 0:
        print("error: factor must be > 0", file=sys.stderr)
        return 2
    if args.chunk_bytes is not None and (args.chunk_bytes < 8 or args.chunk_bytes % 4):
        print("error: --chunk-bytes must be a multiple of 4 and >= 8", file=sys.stderr)
        return 2

    try:
        reader = FloatSignalReader.from_stdin(raw=args.raw_input, sample_rate=args.rate)
    except EOFError:
        return 0
    except StreamFormatError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2

    scaler = ChunkFrequencyScaler(factor=args.factor)
    writer = FloatSignalWriter.to_stdout(sample_rate=reader.sample_rate, raw=args.raw_output)

    try:
        size = args.chunk_bytes // 4 if args.chunk_bytes else max(2, round(reader.sample_rate * 0.04))
        chunks = reader.iter_chunks() if args.factor == 1 else reader.iter_frames(size)
        for chunk in chunks:
            writer.write(scaler.process(chunk))
            writer.flush()
    except BrokenPipeError:
        return 0

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
