"""Map signed vector components or magnitude to the two mono tone controls."""

import math

from lib.sensor_tone import SensorFrame, normalize


def add_vector_args(parser):
    for name in ("pitch", "volume"):
        parser.add_argument(f"--{name}", choices=("x", "y", "z", "mag"), default="mag",
                            help=f"Axis or magnitude controlling {name} (default: mag).")


def vector_frame(pitch, volume, xyz, unit, maximum):
    readings = dict(zip(("x", "y", "z"), xyz))
    readings["mag"] = math.hypot(*xyz)

    def level(source):
        # Components are signed, whereas a stationary magnitude starts at zero.
        return normalize(readings[source], 0 if source == "mag" else -maximum, maximum)

    values = {f"{name}_{unit}": value for name, value in readings.items()}
    return SensorFrame(level(pitch), values, volume_level=level(volume))
