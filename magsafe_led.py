#!/usr/bin/env python3
"""Set or pulse the MagSafe charger LED, or drive it with a mono signal."""

import argparse
import os
from contextlib import contextmanager

from lib.bootstrap import maybe_reexec_venv
from lib.hardware import AppleSMC

maybe_reexec_venv(__file__)

COLORS = {"auto": 0, "off": 1, "green": 3, "amber": 4}


class MagSafeLED(AppleSMC):
    def get(self):
        result = self._read_key("ACLC")
        if not result or result[0] != "ui8 " or len(result[1]) != 1:
            raise RuntimeError("MagSafe LED control (AppleSMC ACLC) is unavailable")
        return result[1][0]

    def set(self, value):
        if not self._write_key("ACLC", bytes([value])):
            error = self._write_error or "could not set the MagSafe LED"
            if os.geteuid() != 0:
                error += "; run magsafe-led with sudo"
            raise RuntimeError(error)

    @classmethod
    @contextmanager
    def open(cls):
        device = cls()
        try:
            device.get()
            yield device
        finally:
            device._close_applesmc()


def main():
    from lib.led_output import parse_led_args, run_led_output
    parser = argparse.ArgumentParser(allow_abbrev=False, description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--set", choices=COLORS, help="Set the LED and exit (auto returns control to macOS).")
    mode.add_argument("--pulse", type=int, help="Ignore stdin and blink the LED N times.")
    parser.add_argument("--color", choices=("green", "amber"), default="green", help="Lit color for pulses and input (default: green).")
    args = parse_led_args(parser)
    if args.set is not None:
        args.set = COLORS[args.set]
    return run_led_output("magsafe-led", args, MagSafeLED.open, on=COLORS[args.color], off=COLORS["off"])


if __name__ == "__main__":
    raise SystemExit(main())
