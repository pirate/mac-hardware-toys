import io
import unittest

import numpy as np

from gyroscope import orientation_levels
from lib.sensor_tone import ToneConfig, ToneMapper
from lib.signal_stream import FloatSignalReader
from screen_color import signal_colors
from trackpad_xy import TrackpadTones


class SensorMappingTests(unittest.TestCase):
    def test_touch_axes_can_swap_and_share_a_coordinate(self):
        mapper = ToneMapper(ToneConfig(48000, 100, 1100, 0, 1))
        self.assertEqual(TrackpadTones(mapper, "y", "x").target((0.2, 0.75)), (850, 0.2))
        self.assertEqual(TrackpadTones(mapper, "x", "x").target((0.2, 0.75)), (300, 0.2))

    def test_gyroscope_maps_each_orientation_independently(self):
        self.assertEqual(orientation_levels((-90, 90, 180), "yaw", "roll"), (0.5, 0.75))

    def test_screen_color_swaps_hue_and_brightness_and_blanks_silence(self):
        rate = 24000
        t = np.arange(rate // 10) / rate
        samples = np.concatenate((0.2 * np.sin(2 * np.pi * 440 * t), np.zeros_like(t))).astype("<f4")
        def render(swap):
            reader = FloatSignalReader(io.BytesIO(samples.tobytes()), rate, bytearray())
            return [rgb for rgb, _ in signal_colors(reader, 2, 30, swap)]

        default, swapped = render(False), render(True)
        self.assertEqual(default[2].index(max(default[2])), 1)
        self.assertGreater(max(swapped[2]), max(default[2]))
        self.assertNotEqual(swapped[2], default[2])
        self.assertEqual(default[-1], (0, 0, 0))
        self.assertEqual(swapped[-1], (0, 0, 0))
