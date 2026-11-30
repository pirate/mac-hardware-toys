#!/usr/bin/env python3
"""Read MSIG1 float32 mono stream from stdin and play to speakers."""


import argparse
import sys
from pathlib import Path

import numpy as np
import sounddevice as sd

REPO_ROOT = Path(__file__).resolve().parent
LIB_ROOT = REPO_ROOT / "lib"
for _p in reversed((LIB_ROOT, REPO_ROOT)):
    if str(_p) not in sys.path:
        sys.path.insert(0, str(_p))

from lib.bootstrap import finite_float, maybe_reexec_venv

maybe_reexec_venv(__file__)

from lib.signal_stream import stream_command, add_raw_input_args


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        allow_abbrev=False,
        description="Play MSIG1 float32 mono stream on default audio output."
    )
    parser.add_argument(
        "--device-rate",
        type=finite_float,
        default=None,
        help="Output device sample rate in Hz (default: output device default).",
    )
    parser.add_argument(
        "--block-size",
        type=int,
        default=1024,
        help="Output block size in frames.",
    )
    add_raw_input_args(parser)
    return parser.parse_args()


@stream_command
def main() -> int:
    args = parse_args()
    if args.block_size <= 0:
        raise SystemExit("--block-size must be > 0")

    from lib.dsp import LinearResampler
    from lib.signal_stream import FloatSignalReader, is_tty_stdin

    if is_tty_stdin():
        raise SystemExit("speaker expects an MSIG1 stream on stdin")

    try:
        reader = FloatSignalReader.from_stdin(raw=args.raw_input, sample_rate=args.rate)
    except EOFError:
        return 0
    input_rate = float(reader.sample_rate)

    if args.device_rate is not None:
        if args.device_rate <= 0:
            raise SystemExit("--device-rate must be > 0")
        output_rate = float(args.device_rate)
    else:
        info = sd.query_devices(None, "output")
        output_rate = float(info.get("default_samplerate", 0.0) or 0.0)
        if output_rate <= 0:
            output_rate = input_rate

    resampler = (
        LinearResampler(input_rate=input_rate, output_rate=output_rate)
        if abs(input_rate - output_rate) > 1e-6
        else None
    )

    with sd.OutputStream(
        channels=1,
        samplerate=output_rate,
        dtype="float32",
        blocksize=args.block_size,
    ) as stream:
        for chunk in reader.iter_chunks(chunk_bytes=8192):
            out = resampler.process(chunk) if resampler is not None else chunk
            if out.size == 0:
                continue
            stream.write(np.asarray(out, dtype=np.float32).reshape(-1, 1))

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
