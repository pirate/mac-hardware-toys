#!/usr/bin/env python3
"""Tune tones in a mono stream to the nearest notes of a scale."""

import argparse

from lib.bootstrap import finite_float, maybe_reexec_venv

maybe_reexec_venv(__file__)

import numpy as np

from lib.pitch import SCALES, ScaleTuner
from lib.signal_stream import (FloatSignalReader, FloatSignalWriter, add_raw_input_args,
                               install_sigpipe_default, stream_command)


def note(text):
    names = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}
    accidental = {"": 0, "#": 1, "b": -1}
    if text[:1].upper() not in names or text[1:] not in accidental:
        raise argparse.ArgumentTypeError("expected a note name such as C, F#, or Bb")
    return (names[text[0].upper()] + accidental[text[1:]]) % 12


@stream_command
def main():
    parser = argparse.ArgumentParser(allow_abbrev=False, description=__doc__)
    parser.add_argument("--scale", choices=SCALES, default="chromatic", help="Target scale (default: chromatic; pentatonic is major pentatonic).")
    parser.add_argument("--root", type=note, default=0, metavar="NOTE", help="Root note (default: C).")
    parser.add_argument("--strength", type=finite_float, default=1.0, help="Pitch correction from 0 to 1 (default: 1).")
    parser.add_argument("--reference-hz", type=finite_float, default=440.0, help="A4 tuning frequency in Hz (default: 440).")
    parser.add_argument("--window-seconds", type=finite_float, default=0.064,
                        help="Analysis window in seconds; longer windows resolve closer pitches (default: 0.064).")
    add_raw_input_args(parser)
    parser.add_argument("--raw-output", action="store_true", help="Write headerless float32 mono samples.")
    args = parser.parse_args()
    if not 0 <= args.strength <= 1 or args.reference_hz <= 0:
        parser.error("--strength must be in 0..1 and --reference-hz must be positive")
    if args.window_seconds <= 0:
        parser.error("--window-seconds must be positive")
    install_sigpipe_default()
    try:
        reader = FloatSignalReader.from_stdin(raw=args.raw_input, sample_rate=args.rate)
    except EOFError:
        return 0
    rate = reader.sample_rate
    writer = FloatSignalWriter.to_stdout(sample_rate=rate, raw=args.raw_output)
    if args.strength == 0:
        for block in reader.iter_chunks():
            writer.write(block)
            writer.flush()
        return 0
    hop = max(2, round(rate * args.window_seconds / 4))
    tuner = ScaleTuner(rate, hop, args.scale, args.root, args.reference_hz, args.strength)
    # Trim startup padding and drain the overlapping windows at EOF, so even a
    # one-sample signal keeps its original length and alignment.
    delay = tuner.size - hop
    remaining = 0

    def emit(block):
        nonlocal delay, remaining
        output = tuner.process(block)
        skip = min(delay, hop)
        delay -= skip
        output = output[skip:skip + remaining]
        if output.size:
            writer.write(output)
            writer.flush()
            remaining -= len(output)

    for block in reader.iter_frames(hop):
        remaining += len(block)
        emit(np.pad(block, (0, hop - len(block))) if len(block) < hop else block)
    while remaining:
        emit(np.zeros(hop))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
