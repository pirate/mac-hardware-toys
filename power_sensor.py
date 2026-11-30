#!/usr/bin/env python3
"""Map system or GPU power consumption in watts to a mono signal."""

import argparse
import math
import sys
import time
from contextlib import ExitStack

from lib.bootstrap import finite_float, maybe_reexec_venv

maybe_reexec_venv(__file__)


def main():
    from lib.mac_telemetry import IOKit
    from lib.polled_sensor import run_polled_sensor
    from lib.sensor_tone import SensorFrame, add_tone_output_args, normalize

    parser = argparse.ArgumentParser(allow_abbrev=False, description=__doc__)
    meters = ("system", "gpu")
    parser.add_argument("--source", choices=meters, default="system", help="Meter for both pitch and volume (default: system).")
    parser.add_argument("--pitch", choices=meters, help="Override the pitch meter.")
    parser.add_argument("--volume", choices=meters, help="Override the volume meter.")
    parser.add_argument("--max-watts", type=finite_float, help="Watts at the top of the tone range (default: system 100, GPU 30).")
    add_tone_output_args(parser)
    args = parser.parse_args()
    pitch = args.pitch or args.source
    volume = args.volume or args.source
    selected = {pitch, volume}
    if args.max_watts is not None and args.max_watts <= 0:
        parser.error("--max-watts must be > 0")
    try:
        io = IOKit()
        with ExitStack() as stack:
            # Many Macs expose only one of these meters. Open only the selected ones.
            if "system" in selected:
                system = stack.enter_context(io.registry_property("AppleSmartBattery", "PowerTelemetryData"))
            if "gpu" in selected:
                gpu = stack.enter_context(io.gpu_energy())
                previous, sampled = gpu(), time.monotonic()
                # A cumulative energy counter needs two real samples to produce watts.
                time.sleep(0.25)

            def read():
                nonlocal previous, sampled
                readings = {}
                if "system" in selected:
                    data = system()
                    if "SystemLoad" not in data:
                        raise RuntimeError("system power telemetry is unavailable")
                    readings["system"] = data["SystemLoad"] / 1000
                if "gpu" in selected:
                    energy, now = gpu(), time.monotonic()
                    readings["gpu"] = (energy - previous) / (now - sampled)
                    previous, sampled = energy, now
                if any(not math.isfinite(w) or w < 0 for w in readings.values()):
                    raise RuntimeError("invalid power counter reading")
                levels = {name: normalize(watts, 0, args.max_watts or (100 if name == "system" else 30))
                          for name, watts in readings.items()}
                data = {"source": pitch, "watts": readings[pitch],
                        "volume_source": volume, "volume_watts": readings[volume]}
                return SensorFrame(levels[pitch], data, levels[volume])

            return run_polled_sensor("power-sensor", args, read, interval=0.5)
    except (OSError, RuntimeError, AttributeError) as exc:
        print(f"power-sensor: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
