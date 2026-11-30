#!/usr/bin/env python3
"""Drive the built-in Caps Lock LED from pulses or an MSIG1 signal."""

import argparse

from lib.bootstrap import maybe_reexec_venv

maybe_reexec_venv(__file__)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        allow_abbrev=False,
        description="Set or pulse the Caps Lock LED, or light it when MSIG1 signal strength crosses a threshold."
    )
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--set", type=int, choices=(0, 1), help="Set the LED to 0 (off) or 1 (on) and exit.")
    mode.add_argument("--pulse", type=int, help="Ignore stdin and blink the LED N times.")
    from lib.led_output import parse_led_args
    return parse_led_args(parser)


def main() -> int:
    args = parse_args()
    from lib.capslock import CapsLockLightController
    from lib.led_output import run_led_output
    return run_led_output("capslock-light", args, CapsLockLightController.open, on=True, off=False)


if __name__ == "__main__":
    raise SystemExit(main())
