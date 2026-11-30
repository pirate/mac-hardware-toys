#!/usr/bin/env python3
"""Stream total Force Touch pressure as a mono tone or JSONL."""

import argparse
import os
import sys
from contextlib import redirect_stdout

from lib.bootstrap import finite_float, maybe_reexec_venv

maybe_reexec_venv(__file__)

from lib.polled_sensor import run_polled_sensor
from lib.sensor_tone import SensorFrame, add_tone_output_args, normalize
from lib.trackpad import trackpad_pressures


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    add_tone_output_args(parser, default_quiet=0.0)
    parser.add_argument("--force-max", type=finite_float, default=300.0,
                        help="Total native pressure mapped to the highest tone (default: 300).")
    parser.add_argument("--fingers-max", type=int, default=5,
                        help="Finger count mapped to full scale (default: 5).")
    for name in ("pitch", "volume"):
        parser.add_argument(f"--{name}", choices=("force", "fingers"), default="force",
                            help=f"Reading controlling {name} (default: force).")
    args = parser.parse_args()
    if args.force_max <= 0:
        parser.error("--force-max must be positive")

    if args.fingers_max <= 0:
        parser.error("--fingers-max must be positive")
    latest = (0.0, 0)

    def receive(pressure, fingers):
        nonlocal latest
        latest = (pressure, fingers)

    def read():
        pressure, fingers = latest
        levels = {"force": normalize(pressure, 0, args.force_max),
                  "fingers": normalize(fingers, 0, args.fingers_max)}
        return SensorFrame(levels[args.pitch], {"force": pressure, "fingers": fingers},
                           volume_level=levels[args.volume])

    try:
        # MultitouchSupport occasionally prints directly to fd 1. Keep that
        # chatter off the pipe, including when the framework shuts down.
        with os.fdopen(os.dup(sys.stdout.fileno()), "w") as output:
            os.dup2(sys.stderr.fileno(), sys.stdout.fileno())
            with redirect_stdout(output), trackpad_pressures(receive):
                return run_polled_sensor("trackpad-force", args, read, interval=0.01)
    except (RuntimeError, OSError) as exc:
        print(f"trackpad-force: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
