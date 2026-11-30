#!/usr/bin/env python3
"""Play a mono tone from finger position on the trackpad."""

import argparse
import json
import sys
import time
from collections import deque

from lib.bootstrap import maybe_reexec_venv

maybe_reexec_venv(__file__)

from lib.sensor_tone import ToneMapper, ToneSynth, add_tone_output_args, tone_config_from_args
from lib.signal_stream import FloatSignalWriter, install_sigpipe_default
from lib.trackpad import trackpad_contacts


def main() -> int:
    parser = argparse.ArgumentParser(
        allow_abbrev=False,
        description="Slide right for higher frequency, up for more volume. Lift your finger to mute.",
    )
    add_tone_output_args(parser, default_quiet=0.0)
    args = parser.parse_args()
    tone = tone_config_from_args(args)
    mapper = ToneMapper(tone)
    install_sigpipe_default()

    # The native callback must return promptly even when a pipeline stops reading.
    # Audio only needs the latest position. JSON also keeps brief taps between reads.
    events = deque([(time.time(), None)], maxlen=256 if args.json else 1)

    def receive(position: tuple[float, float] | None) -> None:
        events.append((time.time(), position))

    try:
        with trackpad_contacts(receive):
            if args.json:
                while True:
                    while events:
                        ts, position = events.popleft()
                        x, y = position or (None, None)
                        frequency, volume = mapper.map(*position) if position else (None, 0.0)
                        record = {"sensor": "trackpad-xy", "time": ts, "x": x, "y": y,
                                  "freq_hz": frequency, "volume": volume}
                        print(json.dumps(record, separators=(",", ":")), flush=True)
                    time.sleep(0.01)

            writer = FloatSignalWriter.to_stdout(sample_rate=tone.sample_rate, raw=args.raw_output)
            synth = ToneSynth(mapper=mapper, sample_rate=tone.sample_rate, initial_amp=0.0)
            frames = max(1, round(tone.sample_rate * 0.01))
            deadline = time.monotonic()
            frequency = tone.low_hz
            while True:
                _, position = events[-1]
                # Keep the oscillator at its last pitch during the short release ramp.
                frequency, volume = mapper.map(*position) if position else (frequency, 0.0)
                writer.write(synth.render_tone(frequency, volume, frames=frames))
                writer.flush()
                deadline = max(deadline + frames / tone.sample_rate, time.monotonic())
                time.sleep(max(0.0, deadline - time.monotonic()))
    except (KeyboardInterrupt, BrokenPipeError):
        return 0
    except RuntimeError as exc:
        print(f"trackpad-xy: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
