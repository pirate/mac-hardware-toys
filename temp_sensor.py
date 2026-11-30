#!/usr/bin/env python3
"""Map a Mac temperature sensor to a mono signal."""

import argparse
import sys

from lib.bootstrap import maybe_reexec_venv

maybe_reexec_venv(__file__)


def main():
    from lib.mac_telemetry import IOKit
    from lib.polled_sensor import run_polled_sensor
    from lib.sensor_tone import SensorFrame, add_tone_output_args, normalize

    parser = argparse.ArgumentParser(allow_abbrev=False, description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--sensor", default="hottest", help="Probe name for both pitch and volume (default: hottest).")
    mode.add_argument("--list", action="store_true", help="List available sensors with temperatures in °C.")
    parser.add_argument("--pitch", help="Pitch probe name from --list, or hottest.")
    parser.add_argument("--volume", help="Volume probe name from --list, or hottest.")
    add_tone_output_args(parser)
    args = parser.parse_args()
    pitch = (args.pitch or args.sensor).casefold()
    volume = (args.volume or args.sensor).casefold()
    try:
        with IOKit().events(5, 15) as events:
            def temperatures(names):
                # Unused probes need no IOKit read. The hottest selector compares all live probes.
                return [(value, name) for name, (value,) in events([0], names) if -40 <= value <= 150]

            def select(readings, probe):
                candidates = [item for item in readings if probe == "hottest" or item[1].casefold() == probe]
                if not candidates:
                    raise RuntimeError(f"no temperature readings for {probe!r}; use --list to see available probes")
                # Some Macs expose duplicate product names for sensors on different dies.
                return max(candidates)

            def read():
                selected = {pitch, volume}
                readings = temperatures(None if "hottest" in selected else selected)
                pitch_value, pitch_name = select(readings, pitch)
                volume_value, volume_name = select(readings, volume)
                data = {"name": pitch_name, "celsius": pitch_value,
                        "volume_name": volume_name, "volume_celsius": volume_value}
                return SensorFrame(normalize(pitch_value, 20, 100), data, normalize(volume_value, 20, 100))

            if args.list:
                readings = temperatures(None)
                if not readings:
                    raise RuntimeError("no temperature sensors available")
                for celsius, name in sorted(readings, key=lambda row: row[1]):
                    print(f"{name}\t{celsius:.1f} °C")
                return 0
            return run_polled_sensor("temp-sensor", args, read, interval=0.5)
    except (OSError, RuntimeError, AttributeError) as exc:
        print(f"temp-sensor: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
