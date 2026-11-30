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
    FloatSignalReader, StreamFormatError, add_output_mapping, add_raw_input_args, read_header,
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


class ScreenOutput:
    info = {}
    title = "screen-color"

    def __init__(self):
        import cv2

        self.cv = cv2
        # The macOS HighGUI backend sizes the content from its first image
        # even after resizeWindow. Start with the intended visible dimensions.
        self.image = np.zeros((320, 480, 3), dtype=np.uint8)
        self.color = None
        self.opened = False

    def render(self, values):
        if not all(isinstance(color, list) and len(color) == 3 and
                   all(isinstance(n, int) and 0 <= n <= 255 for n in color) for color in values):
            raise ValueError("expected three RGB channels in 0..255")
        # Mix light additively in RGB. Hue is circular, so averaging hue values
        # would turn two almost-red pitches into an unrelated color.
        rgb = [min(255, sum(channels)) for channels in zip(*values)]
        if not self.opened:
            self.cv.namedWindow(self.title, self.cv.WINDOW_NORMAL)
            self.cv.resizeWindow(self.title, 480, 320)
            self.opened = True
        if rgb != self.color:
            self.color = rgb
            self.image[:] = rgb[::-1]
            self.cv.imshow(self.title, self.image)

    def tick(self):
        if self.opened:
            key = self.cv.waitKey(1) & 0xff
            if key in (27, ord("q")) or self.cv.getWindowProperty(self.title, self.cv.WND_PROP_VISIBLE) < 1:
                raise EOFError("window closed")

    def restore(self):
        self.close()

    def close(self):
        if self.opened:
            self.cv.destroyAllWindows()
            self.cv.waitKey(1)
            self.opened = False
            self.color = None


def open_screen_output(options):
    return ScreenOutput()


def show(reader, gain, fps, swap):
    from lib.output_bus import Output

    frames = queue.Queue(maxsize=2)

    def read_colors():
        try:
            for frame in signal_colors(reader, gain, fps, swap):
                frames.put(frame)
        except Exception as exc:
            frames.put(exc)
        else:
            frames.put(None)

    # A producer may leave stdin open indefinitely. Keep checking the shared
    # window's connection while the background reader waits for more samples.
    with Output("screen-color") as output:
        threading.Thread(target=read_colors, daemon=True).start()
        deadline = time.monotonic()
        while not output.disconnected():
            delay = deadline - time.monotonic()
            if delay > 0:
                time.sleep(min(0.05, delay))
                continue
            try:
                frame = frames.get(timeout=0.05)
            except queue.Empty:
                continue
            if frame is None:
                return 0
            if isinstance(frame, Exception):
                raise frame
            rgb, duration = frame
            output.write(rgb)
            deadline = max(time.monotonic(), deadline + duration)
    return 0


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
    except (BrokenPipeError, ConnectionResetError):
        return 0
    except StreamFormatError:
        raise
    except RuntimeError as exc:
        parser.exit(1, f"screen-color: {exc}\n")
    except ImportError:
        parser.exit(1, "screen-color: OpenCV with macOS window support is required\n")


if __name__ == "__main__":
    raise SystemExit(main())
