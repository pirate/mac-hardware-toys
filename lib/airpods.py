"""Map Core Motion headphone acceleration or angular velocity to a mono stream."""

import argparse
import math
import platform
import socket
import subprocess
import tempfile
import sys
from pathlib import Path

from lib.bootstrap import finite_float
from lib.polled_sensor import run_polled_sensor
from lib.sensor_tone import add_tone_output_args, tone_config_from_args
from lib.shared_sensor import shared_readings
from lib.vector_sensor import add_vector_args, vector_frame


def run_airpods(sensor_name, kind):
    acceleration = kind == "acceleration"
    unit = "g" if acceleration else "dps"
    description = "linear acceleration (g)" if acceleration else "angular velocity (degrees per second)"
    parser = argparse.ArgumentParser(description=f"Stream headphone {description} as a mono tone or JSONL.",
                                     allow_abbrev=False)
    add_tone_output_args(parser)
    add_vector_args(parser)
    parser.add_argument("--max-g" if acceleration else "--max-dps", dest="maximum", type=finite_float,
                        default=1.0 if acceleration else 180.0,
                        help=f"Full-scale {description} (default: %(default)g).")
    args = parser.parse_args()
    if args.maximum <= 0:
        parser.error("the full-scale reading must be positive")
    tone_config_from_args(args)
    if sys.platform != "darwin" or int(platform.mac_ver()[0].split(".")[0]) < 14:
        print(f"{sensor_name}: requires macOS 14 or newer", file=sys.stderr)
        return 1

    try:
        with shared_readings("airpods") as sample:
            def read():
                values = sample()
                xyz = values[:3] if acceleration else tuple(map(math.degrees, values[3:]))
                return vector_frame(args.pitch, args.volume, xyz, unit, args.maximum)
            return run_polled_sensor(sensor_name, args, read, interval=0, cancel_read=sample.cancel)
    except KeyboardInterrupt:
        return 0
    except (RuntimeError, OSError) as exc:
        print(f"{sensor_name}: {exc}", file=sys.stderr)
        return 1


def headphone_samples():
    helper = Path(__file__).with_name("HeadphoneMotion.app").resolve()
    # Launch Services attributes the consent prompt to the app carrying
    # NSMotionUsageDescription, regardless of which terminal hosts Python.
    with tempfile.TemporaryDirectory(dir="/tmp", prefix="headphone-motion-") as directory, \
            socket.socket(socket.AF_UNIX) as server:
        address = str(Path(directory) / "motion")
        server.bind(address)
        server.listen(1)
        server.settimeout(10)
        subprocess.run(["/usr/bin/open", "-n", "-g", str(helper), "--args", address], check=True)
        conn, _ = server.accept()
        with conn, conn.makefile("r") as stream:
            for line in stream:
                if line.startswith("error "):
                    raise RuntimeError(line.removeprefix("error ").strip())
                values = tuple(map(float, line.split()))
                if len(values) != 6 or not all(map(math.isfinite, values)):
                    raise RuntimeError("invalid headphone motion sample")
                yield values
            raise RuntimeError("headphone motion stream ended")
