import ctypes
import unittest

from lib.trackpad import _Contact
from lib.vector_sensor import vector_frame


class MotionInputsTests(unittest.TestCase):
    def test_force_field_layout(self):
        # A stride change would read the next finger's data as pressure.
        self.assertEqual(ctypes.sizeof(_Contact), 96)
        self.assertEqual(_Contact.pressure.offset, 52)

    def test_signed_pitch_and_magnitude_volume(self):
        frame = vector_frame("x", "mag", (-0.3, 0.4, 0), "g", 1)
        self.assertAlmostEqual(frame.level, 0.35)
        self.assertAlmostEqual(frame.volume_level, 0.5)
        self.assertAlmostEqual(frame.values["mag_g"], 0.5)
        self.assertEqual(frame.values["x_g"], -0.3)
