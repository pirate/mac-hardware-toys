#!/usr/bin/env python3
"""Map ambient illuminance and color to a mono tone."""

import argparse
import math
import sys

from lib.bootstrap import maybe_reexec_venv

maybe_reexec_venv(__file__)


def main():
    from lib.mac_telemetry import IOKit
    from lib.polled_sensor import run_polled_sensor
    from lib.sensor_tone import SensorFrame, add_tone_output_args, clamp01, normalize

    parser = argparse.ArgumentParser(allow_abbrev=False, description=__doc__)
    channels = ("lux", "x", "y", "z", "ch0", "ch1", "ch2", "ch3")
    axes = (*channels, "chromaticity-x", "chromaticity-y")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--channel", choices=channels, default="lux",
                      help="Illuminance, CIE XYZ component, or raw optical channel (default: lux).")
    mode.add_argument("--color-aware", action="store_true", help="Map CIE x chromaticity to pitch and illuminance to volume.")
    parser.add_argument("--pitch", choices=axes, help="Override the pitch source.")
    parser.add_argument("--volume", choices=axes, help="Override the volume source.")
    add_tone_output_args(parser)
    args = parser.parse_args()
    pitch = args.pitch or ("chromaticity-x" if args.color_aware else args.channel)
    volume = args.volume or args.channel
    try:
        with IOKit().events(4, 12) as events:
            def read():
                for _, values in events(range(10)):
                    lux, ch0, ch1, ch2, ch3, _, color_space, x, y, z = values
                    data = {"lux": lux, "ch0": ch0, "ch1": ch1, "ch2": ch2, "ch3": ch3}
                    # Apple's ambient-light event labels its components with a color space.
                    if color_space == 1:
                        data.update(x=x, y=y, z=z)
                        total = x + y + z
                        data.update(chromaticity_x=x / total if total else 0, chromaticity_y=y / total if total else 0)

                    def level(source):
                        key = source.replace("-", "_")
                        if key not in data:
                            raise RuntimeError("this ambient light sensor does not report CIE XYZ")
                        if source.startswith("chromaticity"):
                            return normalize(data[key], 0.15, 0.65)
                        # Log illuminance keeps indoor changes audible across the daylight range.
                        maximum = 65535 if source.startswith("ch") else 20000
                        return clamp01(math.log1p(max(0, data[key])) / math.log1p(maximum))

                    return SensorFrame(level(pitch), data, level(volume))
                raise RuntimeError("ambient light sensor is unavailable")

            return run_polled_sensor("ambient-light", args, read, interval=0.1)
    except (OSError, RuntimeError, AttributeError) as exc:
        print(f"ambient-light: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
