#!/usr/bin/env python3
"""Stream AirPods acceleration as a mono tone or JSONL."""

from lib.bootstrap import maybe_reexec_venv

maybe_reexec_venv(__file__)

from lib.airpods import run_airpods


def main() -> int:
    return run_airpods("airpods-accelerometer", "acceleration")


if __name__ == "__main__":
    raise SystemExit(main())
