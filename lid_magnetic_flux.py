#!/usr/bin/env python3
"""Stream the lid sensor's magnetic flux state as a mono tone or JSONL."""

import argparse
import sys

from lib.bootstrap import maybe_reexec_venv

maybe_reexec_venv(__file__)

from lib.hid_sensor import sensor_elements
from lib.polled_sensor import run_polled_sensor
from lib.sensor_tone import SensorFrame, add_tone_output_args, normalize


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    add_tone_output_args(parser)
    args = parser.parse_args()
    try:
        # The hinge reports angle and flux separately. Report 5 is a discrete
        # hardware state whose declared logical bounds define its tone range.
        with sensor_elements((0x484,), name="lid magnetic flux sensor",
                             collection=0x8A, report_id=5) as (hid, elements, read):
            element, = elements
            low = hid.IOHIDElementGetLogicalMin(element)
            high = hid.IOHIDElementGetLogicalMax(element)
            if high <= low:
                raise RuntimeError("lid magnetic flux element has no logical range")

            def sample():
                raw = read(element)
                return SensorFrame(normalize(raw, low, high), {"magnetic_flux_raw": raw})

            return run_polled_sensor("lid-magnetic-flux", args, sample, interval=0.04)
    except (RuntimeError, OSError) as exc:
        print(f"lid-magnetic-flux: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
