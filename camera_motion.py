#!/usr/bin/env python3
"""Turn movement between camera frames into a mono tone."""

import argparse
import time

from lib.bootstrap import finite_float, maybe_reexec_venv

maybe_reexec_venv(__file__)


def motion_frame(cv, previous, image, gain):
    from lib.sensor_tone import SensorFrame

    # Area averaging reduces sensor noise and keeps the cost independent of camera resolution.
    small = cv.resize(image, (80, 60), interpolation=cv.INTER_AREA)
    gray = cv.cvtColor(small, cv.COLOR_BGR2GRAY)
    difference = 0.0 if previous is None else cv.mean(cv.absdiff(previous, gray))[0] / 255.0
    return gray, SensorFrame(min(1.0, gain * difference), {"motion": difference})


def camera_samples(device):
    """Capture once per device; sensitivity and tone mapping belong to each reader."""
    try:
        import cv2
    except ImportError as exc:
        raise RuntimeError("OpenCV with macOS camera support is required") from exc
    capture = cv2.VideoCapture(device, cv2.CAP_AVFOUNDATION)
    try:
        if not capture.isOpened():
            raise RuntimeError(f"cannot open camera {device}; check Camera access in System Settings")
        previous = None
        deadline = time.monotonic() + 6
        while True:
            ok, image = capture.read()
            if not ok or image is None:
                # AVFoundation may open the device several seconds before its
                # first frame arrives, particularly for a Continuity Camera.
                if previous is None and time.monotonic() < deadline:
                    time.sleep(0.03)
                    continue
                raise RuntimeError("camera stopped delivering frames")
            previous, frame = motion_frame(cv2, previous, image, 1)
            yield (frame.values["motion"],)
            # Some AVFoundation cameras return the last image immediately when
            # polled between exposures. Sample at a video cadence in that case.
            time.sleep(1 / 30)
    finally:
        capture.release()


def main():
    from lib.polled_sensor import run_polled_sensor
    from lib.sensor_tone import SensorFrame, add_tone_output_args, tone_config_from_args
    from lib.shared_sensor import shared_readings

    parser = argparse.ArgumentParser(allow_abbrev=False, description=__doc__)
    parser.add_argument("--device", type=int, default=0, help="Camera index (default: 0).")
    parser.add_argument("--gain", type=finite_float, default=8, help="Motion sensitivity (default: 8).")
    add_tone_output_args(parser, default_quiet=0.0)
    args = parser.parse_args()
    if args.device < 0 or args.gain < 0:
        parser.error("--device and --gain must be nonnegative")
    tone_config_from_args(args)
    try:
        with shared_readings(f"camera-{args.device}") as measurement:
            def read():
                motion, = measurement()
                return SensorFrame(min(1, args.gain * motion), {"motion": motion})
            return run_polled_sensor("camera-motion", args, read, interval=0, cancel_read=measurement.cancel)
    except (OSError, RuntimeError) as exc:
        parser.exit(1, f"camera-motion: {exc}\n")


if __name__ == "__main__":
    raise SystemExit(main())
