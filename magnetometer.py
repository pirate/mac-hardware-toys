#!/usr/bin/env python3
"""Stream a three-axis HID magnetometer as a mono tone or JSONL."""

import argparse
import sys

from lib.bootstrap import finite_float, maybe_reexec_venv

maybe_reexec_venv(__file__)

from lib.hid_sensor import sensor_elements
from lib.polled_sensor import run_polled_sensor
from lib.sensor_tone import add_tone_output_args
from lib.vector_sensor import add_vector_args, vector_frame


def field_conversion(unit, exponent, logical, physical):
    # USB HID Sensor Usages §1.13 defines milligauss when Unit is omitted.
    # Descriptors can also supply Gauss and a signed four-bit decimal exponent.
    # HUT's Gauss descriptor bytes 01 E1 F0 00 decode little-endian in
    # IOKit. Some sensor descriptors use the Linux SENSOR_UNITS_GAUSS constant.
    unit_microtesla = {0: 0.1, 0x00F0E101: 100.0, 0x01E1F000: 100.0}
    if unit not in unit_microtesla:
        raise RuntimeError(f"unrecognized HID magnetic field unit {unit:#x}")
    exp = exponent & 0xF
    scale = unit_microtesla[unit] * 10 ** (exp if exp < 8 else exp - 16)
    if physical == (0, 0) or logical == physical:
        return scale, 0.0
    if logical[0] == logical[1]:
        raise RuntimeError("magnetic field axis has no logical range")
    slope = (physical[1] - physical[0]) / (logical[1] - logical[0])
    return slope * scale, (physical[0] - logical[0] * slope) * scale


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    add_tone_output_args(parser)
    add_vector_args(parser)
    parser.add_argument("--field-max", type=finite_float, default=100.0,
                        help="Full-scale magnetic field in microteslas (default: 100).")
    args = parser.parse_args()
    if args.field_max <= 0:
        parser.error("--field-max must be positive")
    try:
        with sensor_elements((0x485, 0x486, 0x487), name="three-axis HID magnetometer") as (hid, elements, read):
            factors = [field_conversion(
                hid.IOHIDElementGetUnit(el), hid.IOHIDElementGetUnitExponent(el),
                (hid.IOHIDElementGetLogicalMin(el), hid.IOHIDElementGetLogicalMax(el)),
                (hid.IOHIDElementGetPhysicalMin(el), hid.IOHIDElementGetPhysicalMax(el)),
            ) for el in elements]

            def sample():
                xyz = [read(el) * slope + offset for el, (slope, offset) in zip(elements, factors)]
                return vector_frame(args.pitch, args.volume, xyz, "ut", args.field_max)

            return run_polled_sensor("magnetometer", args, sample, interval=0.02)
    except (RuntimeError, OSError) as exc:
        print(f"magnetometer: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
