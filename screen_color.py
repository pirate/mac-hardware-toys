#!/usr/bin/env python3
"""Show pitch as hue and signal level as brightness in a resizable window."""

import argparse
import colorsys
import math
import os
import queue
import sys
import threading
import time

from lib.bootstrap import finite_float, maybe_reexec_venv

maybe_reexec_venv(__file__)

import numpy as np

from lib.pitch import DominantPitch
from lib.signal_stream import (
    FloatSignalReader, add_output_mapping, add_raw_input_args, read_header,
    stream_command, swapped_output_mapping,
)


def signal_colors(reader, gain, fps, swap=False):
    pitch = DominantPitch(reader.sample_rate)
    pitch_level = 0.0
    for frame in reader.iter_frames(max(1, round(reader.sample_rate / fps))):
        hz = pitch.update(frame)
        if hz and hz > 0:
            pitch_level = min(1.0, max(0.0, math.log2(hz / 110) / 5))
        rms = math.sqrt(float(np.mean(np.square(frame, dtype=np.float64))))
        loudness = min(1.0, gain * rms)
        hue, brightness = (loudness, pitch_level) if swap else (pitch_level, loudness)
        rgb = colorsys.hsv_to_rgb(0.8 * hue, 1, brightness if loudness else 0.0)
        yield tuple(round(component * 255) for component in rgb), len(frame) / reader.sample_rate


def show(reader, gain, fps, swap):
    import cv2

    frames = queue.Queue(maxsize=2)

    def read_colors():
        try:
            for color in signal_colors(reader, gain, fps, swap):
                frames.put(color)
        except Exception as exc:
            # Relay reader failures so the GUI cannot wait forever for its next frame.
            frames.put(exc)
        else:
            frames.put(None)

    # Cocoa handles events on the main thread. Blocking pipe reads must leave
    # the window responsive even if the producer pauses between sensor samples.
    threading.Thread(target=read_colors, daemon=True).start()
    title = "screen-color"
    opened = False
    deadline = time.monotonic()
    image = np.zeros((32, 48, 3), dtype=np.uint8)
    try:
        while True:
            if not opened or time.monotonic() >= deadline:
                try:
                    frame = frames.get(timeout=0.01)
                except queue.Empty:
                    frame = False
                if frame is None:
                    return 0
                if isinstance(frame, Exception):
                    raise frame
                if frame:
                    rgb, duration = frame
                    if not opened:
                        cv2.namedWindow(title, cv2.WINDOW_NORMAL)
                        cv2.resizeWindow(title, 480, 320)
                        opened = True
                        deadline = time.monotonic()
                    image[:] = rgb[::-1]
                    cv2.imshow(title, image)
                    # A file or fast generator gets the same timing as a live sensor.
                    deadline = max(time.monotonic(), deadline + duration)
            if opened:
                if (cv2.waitKey(5) & 0xff) in (27, ord("q")):
                    return 0
                if cv2.getWindowProperty(title, cv2.WND_PROP_VISIBLE) < 1:
                    return 0
    finally:
        if opened:
            cv2.destroyAllWindows()


@stream_command
def main():
    parser = argparse.ArgumentParser(allow_abbrev=False, description=__doc__)
    parser.add_argument("--gain", type=finite_float, default=2, help="Brightness gain (default: 2).")
    parser.add_argument("--fps", type=finite_float, default=30, help="Color updates per second (default: 30).")
    targets = ("hue", "brightness")
    add_output_mapping(parser, targets)
    add_raw_input_args(parser)
    args = parser.parse_args()
    swap = swapped_output_mapping(parser, args, targets)
    if args.gain < 0 or args.fps <= 0:
        parser.error("--gain must be nonnegative and --fps must be positive")
    if sys.stdin.isatty():
        parser.error("pipe a mono stream into screen-color")
    # Give the reader its own buffered descriptor so a stalled producer cannot
    # hold Python's global stdin lock during shutdown when the user closes the window.
    stream = os.fdopen(os.dup(sys.stdin.fileno()), "rb")
    try:
        rate, prefix = read_header(stream, raw=args.raw_input, sample_rate=args.rate)
        reader = FloatSignalReader(stream, rate, bytearray(prefix))
        return show(reader, args.gain, args.fps, swap)
    except EOFError:
        return 0
    except ImportError:
        parser.exit(1, "screen-color: OpenCV with macOS window support is required\n")


if __name__ == "__main__":
    raise SystemExit(main())
