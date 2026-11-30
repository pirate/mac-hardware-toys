#!/usr/bin/env python3
"""Mix mono streams from files, pipes, or stdin."""

import argparse
import math
import sys
from contextlib import ExitStack
from itertools import zip_longest

from lib.bootstrap import maybe_reexec_venv

maybe_reexec_venv(__file__)

import numpy as np

from lib.dsp import LinearResampler
from lib.signal_stream import (
    FloatSignalReader, FloatSignalWriter, StreamFormatError, add_raw_input_args,
    group_frames, install_sigpipe_default, read_header, stream_command,
)


def frames(reader, rate, size):
    if reader.sample_rate == rate:
        yield from reader.iter_frames(size)
        return
    resampler = LinearResampler(reader.sample_rate, rate)

    def chunks():
        # Read about one output block of signal time from each producer.
        count = max(1, math.ceil(size * reader.sample_rate / rate))
        for chunk in reader.iter_chunks(count * 4):
            yield from resampler.blocks(chunk, block_size=size)
        yield from resampler.blocks(np.empty(0), block_size=size, final=True)

    yield from group_frames(chunks(), size)


@stream_command
def main():
    parser = argparse.ArgumentParser(allow_abbrev=False, description=__doc__)
    parser.add_argument("inputs", nargs="+", metavar="INPUT", help="MSIG1 file or pipe path, or - for stdin.")
    add_raw_input_args(parser)
    parser.add_argument("--raw-output", action="store_true", help="Write headerless float32 mono samples.")
    args = parser.parse_args()
    if args.inputs.count("-") > 1:
        parser.error("stdin (-) can appear only once")
    install_sigpipe_default()
    with ExitStack() as stack:
        readers = []
        for name in args.inputs:
            try:
                source = sys.stdin.buffer if name == "-" else stack.enter_context(open(name, "rb"))
                rate, prefix = read_header(source, raw=args.raw_input, sample_rate=args.rate)
            except EOFError:
                continue
            except (OSError, StreamFormatError) as exc:
                parser.error(f"{name}: {exc}")
            readers.append(FloatSignalReader(source, rate, bytearray(prefix)))
        if not readers:
            return 0
        # Using the highest input rate retains the bandwidth of every source.
        rate = max(reader.sample_rate for reader in readers)
        writer = FloatSignalWriter.to_stdout(sample_rate=rate, raw=args.raw_output)
        size = max(1, min(8192, round(rate * 0.01)))
        for blocks in zip_longest(*(frames(reader, rate, size) for reader in readers)):
            active = [block for block in blocks if block is not None]
            mixed = np.zeros(max(map(len, active)), dtype=np.float64)
            for block in active:
                mixed[:len(block)] += block
            # Fixed gain keeps the remaining signals steady when a shorter input ends.
            writer.write(mixed / len(args.inputs))
            writer.flush()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
