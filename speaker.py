#!/usr/bin/env python3
"""Read MSIG1 float32 mono stream from stdin and play to speakers."""


import argparse
from collections import deque
import threading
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
        default=0,
        help="Playback block size in frames (default: device-selected).",
    )
    add_raw_input_args(parser)
    return parser.parse_args()


@stream_command
def main() -> int:
    args = parse_args()
    if args.block_size < 0:
        raise SystemExit("--block-size must be >= 0")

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

    # Blocking PortAudio writes add a second playback buffer on Core Audio.
    # Supply the device callback directly and bound read-ahead for live pipes.
    block = args.block_size or max(1, round(output_rate * 0.004))
    ready = deque()
    finished = threading.Event()
    room = threading.Event()
    submitted = consumed = 0
    device_frames = block
    pending = np.empty(0, dtype=np.float32)

    def playback(out, frames, _times, _status):
        nonlocal pending, consumed, device_frames
        device_frames = frames
        out.fill(0)
        offset = 0
        while offset < frames:
            if not len(pending):
                if not ready:
                    break
                chunk = ready.popleft()
                if chunk is None:
                    raise sd.CallbackStop
                pending = chunk
            n = min(len(pending), frames - offset)
            out[offset:offset + n, 0] = pending[:n]
            pending = pending[n:]
            offset += n
            consumed += n
        room.set()

    with sd.OutputStream(
        channels=1, samplerate=output_rate, dtype="float32", blocksize=args.block_size,
        latency="low", callback=playback, finished_callback=finished.set,
    ) as stream:
        def enqueue(chunk):
            nonlocal submitted
            # Count frames, since pipe reads can contain a single sample and the
            # host may change its callback size. Keep two device buffers available.
            room.clear()
            while submitted - consumed >= max(3 * block, 2 * device_frames):
                room.wait(0.1)
                room.clear()
                if not stream.active:
                    raise SystemExit("speaker: output device stopped")
            submitted += len(chunk)
            ready.append(chunk)

        for chunk in reader.iter_chunks(chunk_bytes=block * 4):
            if resampler is None:
                enqueue(chunk)
            else:
                for samples in resampler.blocks(chunk, block_size=block):
                    enqueue(samples)
        if resampler is not None:
            for tail in resampler.blocks([], block_size=block, final=True):
                enqueue(tail)
        # Let the device play the final partial buffer before closing the stream.
        ready.append(None)
        while not finished.wait(0.1):
            if not stream.active:
                break

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
