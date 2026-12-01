#!/usr/bin/env python3
"""Play one tone per finger on the trackpad."""

import argparse
import json
import os
import sys
import time
from collections import deque

from lib.bootstrap import maybe_reexec_venv

maybe_reexec_venv(__file__)

import numpy as np

from lib.sensor_tone import ToneMapper, ToneSynth, add_tone_output_args, tone_config_from_args
from lib.signal_stream import FloatSignalWriter, install_sigpipe_default
from lib.trackpad import trackpad_contacts


class TrackpadTones:
    def __init__(self, mapper: ToneMapper, pitch="x", volume="y") -> None:
        self.mapper = mapper
        self.pitch = 0 if pitch == "x" else 1
        self.volume = 0 if volume == "x" else 1
        self.voices: dict[int, ToneSynth] = {}

    def target(self, position):
        return self.mapper.map(position[self.pitch], position[self.volume])

    def render(self, positions: dict[int, tuple[float, float]], frames: int) -> np.ndarray:
        samples = np.zeros(frames, dtype=np.float32)
        # Normalize only when the combined amplitudes could clip, so touching a
        # quiet spot doesn't turn down an existing tone. Ramp each voice to its
        # adjusted amplitude, including fading released fingers to zero.
        targets = {key: self.target(position) for key, position in positions.items()}
        divisor = max(1.0, sum(volume for _, volume in targets.values()))
        for key, (frequency, volume) in targets.items():
            if key not in self.voices:
                self.voices[key] = ToneSynth(mapper=self.mapper,
                                             sample_rate=self.mapper.config.sample_rate,
                                             initial_amp=0.0, initial_freq=frequency)
            samples += self.voices[key].render_tone(frequency, volume / divisor, frames=frames)
        for key in self.voices.keys() - targets.keys():
            samples += self.voices.pop(key).release(frames=frames)
        return samples


def main() -> int:
    parser = argparse.ArgumentParser(
        allow_abbrev=False,
        description="Play one tone per finger. Slide right for higher frequency, up for more volume.",
    )
    add_tone_output_args(parser, default_quiet=0.0)
    parser.add_argument("--pitch", choices=("x", "y"), default="x", help="Touch coordinate controlling pitch (default: x).")
    parser.add_argument("--volume", choices=("x", "y"), default="y", help="Touch coordinate controlling volume (default: y).")
    args = parser.parse_args()
    tone = tone_config_from_args(args)
    mapper = ToneMapper(tone)
    install_sigpipe_default()

    # The native callback must return promptly even when a pipeline stops reading.
    # Audio only needs the latest frame. JSON also keeps brief taps between reads.
    events = deque([(time.time(), {})], maxlen=256 if args.json else 1)

    def receive(positions: dict[int, tuple[float, float]]) -> None:
        events.append((time.time(), positions))

    try:
        # MultitouchSupport can printf diagnostics to stdout, even during process
        # shutdown. Reserve the original pipe for samples/JSON before opening it.
        with os.fdopen(os.dup(sys.stdout.fileno()), "wb") as output:
            os.dup2(sys.stderr.fileno(), sys.stdout.fileno())
            writer = FloatSignalWriter(output, tone.sample_rate)
            # The format is known before the first touch. Let downstream devices
            # open in parallel with MultitouchSupport instead of queuing old touches.
            if not args.raw_output and not args.json:
                writer.write_header()
            with trackpad_contacts(receive):
                stream(events, mapper, args, writer)
    except (KeyboardInterrupt, BrokenPipeError):
        return 0
    except RuntimeError as exc:
        print(f"trackpad-xy: {exc}", file=sys.stderr)
        return 1
    return 0


def stream(events, mapper, args, writer: FloatSignalWriter) -> None:
    synth = TrackpadTones(mapper, args.pitch, args.volume)
    if args.json:
        while True:
            while events:
                ts, positions = events.popleft()
                touches = []
                for key, (x, y) in positions.items():
                    frequency, volume = synth.target((x, y))
                    touches.append({"id": key, "x": x, "y": y, "freq_hz": frequency, "volume": volume})
                record = {"sensor": "trackpad-xy", "time": ts, "touches": touches}
                writer.stream.write((json.dumps(record, separators=(",", ":")) + "\n").encode())
                writer.flush()
            time.sleep(0.01)

    rate = mapper.config.sample_rate
    frames = max(1, round(rate * 0.01))
    deadline = time.monotonic()
    while True:
        _, positions = events[-1]
        writer.write(synth.render(positions, frames))
        writer.flush()
        # Pace even a fast downstream reader at the advertised sample rate.
        deadline = max(deadline + frames / rate, time.monotonic())
        time.sleep(max(0.0, deadline - time.monotonic()))


if __name__ == "__main__":
    raise SystemExit(main())
