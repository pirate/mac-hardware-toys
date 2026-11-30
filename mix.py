#!/usr/bin/env python3
"""Mix mono streams from files, pipes, or stdin."""

import argparse
import math
import os
import stat
import threading
from collections import deque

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


class MixInput:
    def __init__(self, name, args, changed):
        self.name = name
        self.rate = None
        self.done = False
        self.error = None
        self.blocks = deque()
        self.changed = changed
        self.output_rate = None
        self.size = None
        self.regular = stat.S_ISREG((os.fstat(0) if name == "-" else os.stat(name)).st_mode)
        self.worker = threading.Thread(target=self.read, args=(args,), daemon=True)

    def read(self, args):
        try:
            # Opening a FIFO can itself block until its writer starts. Each source
            # owns its descriptor, including stdin, so it cannot delay the others.
            with (os.fdopen(os.dup(0), "rb") if self.name == "-" else open(self.name, "rb")) as source:
                try:
                    rate, prefix = read_header(source, raw=args.raw_input, sample_rate=args.rate)
                except EOFError:
                    return
                reader = FloatSignalReader(source, rate, bytearray(prefix))
                with self.changed:
                    self.rate = rate
                    self.changed.notify_all()
                    self.changed.wait_for(lambda: self.output_rate is not None)
                for block in frames(reader, self.output_rate, self.size):
                    with self.changed:
                        # Apply backpressure to fast files, with at most four blocks
                        # of lookahead per input and no effect on slower readers.
                        self.changed.wait_for(lambda: len(self.blocks) < 4)
                        self.blocks.append(block)
                        self.changed.notify_all()
        except Exception as exc:
            self.error = exc
        finally:
            with self.changed:
                self.done = True
                self.changed.notify_all()


def mix_inputs(inputs, changed, raw):
    def check_errors():
        for source in inputs:
            if source.error is not None:
                raise StreamFormatError(f"{source.name}: {source.error}") from source.error

    for source in inputs:
        source.worker.start()
    with changed:
        changed.wait_for(lambda: any(s.rate is not None or s.error for s in inputs) or all(s.done for s in inputs))
        check_errors()
        # Choose the highest rate among ready headers. Regular files always
        # participate; a live producer may arrive later at any sample rate.
        changed.wait_for(lambda: all(s.rate is not None or s.done for s in inputs), timeout=0.03)
        changed.wait_for(lambda: all(not s.regular or s.rate is not None or s.done for s in inputs))
        check_errors()
        rates = [s.rate for s in inputs if s.rate is not None]
        if not rates:
            return
        rate = max(rates)
        size = max(1, min(8192, round(rate * 0.01)))
        for source in inputs:
            source.output_rate, source.size = rate, size
        changed.notify_all()

    writer = FloatSignalWriter.to_stdout(sample_rate=rate, raw=raw)
    while True:
        with changed:
            changed.wait_for(lambda: any(s.blocks or s.error for s in inputs) or all(s.done for s in inputs))
            check_errors()
            if not any(s.blocks for s in inputs):
                return
            # Leave a block of jitter tolerance to align simultaneous live sources.
            # An idle producer then contributes silence while the others advance.
            if not all(s.blocks or s.done for s in inputs):
                timeout = min(0.05, size / rate) if any(not s.regular and not s.done for s in inputs) else None
                changed.wait_for(lambda: all(s.blocks or s.done for s in inputs) or any(s.error for s in inputs),
                                 timeout=timeout)
            check_errors()
            blocks = [s.blocks.popleft() for s in inputs if s.blocks]
            changed.notify_all()
        mixed = np.zeros(max(map(len, blocks)), dtype=np.float64)
        for block in blocks:
            mixed[:len(block)] += block
        # Float streams retain headroom so ending one source never rescales the others.
        writer.write(mixed)
        writer.flush()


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
    changed = threading.Condition()
    try:
        inputs = [MixInput(name, args, changed) for name in args.inputs]
        mix_inputs(inputs, changed, args.raw_output)
    except (OSError, StreamFormatError) as exc:
        parser.error(str(exc))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
