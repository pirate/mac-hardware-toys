import ctypes
import unittest

from lib.trackpad import _Contact
from lib.vector_sensor import vector_frame
from magnetometer import field_conversion


class MotionInputsTests(unittest.TestCase):
    def test_force_field_layout(self):
        # A stride change would read the next finger's data as pressure.
        self.assertEqual(ctypes.sizeof(_Contact), 96)
        self.assertEqual(_Contact.pressure.offset, 52)

    def test_flux_units_and_descriptor_scales(self):
        # USB HID defaults to milligauss. An explicit gauss with a -3
        # exponent expresses the same field with a different descriptor.
        logical = (-1000, 1000)
        for unit, exp in [(0, 0), (0x00F0E101, 0xD), (0x01E1F000, 0xD)]:
            factor, offset = field_conversion(unit, exp, logical, (0, 0))
            self.assertAlmostEqual(500 * factor + offset, 50.0)
        slope, offset = field_conversion(0x00F0E101, 0, (0, 1000), (-1, 1))
        self.assertEqual(750 * slope + offset, 50)
        with self.assertRaisesRegex(RuntimeError, "unrecognized"):
            field_conversion(1, 0, logical, (0, 0))

    def test_signed_pitch_and_magnitude_volume(self):
        frame = vector_frame("x", "mag", (-0.3, 0.4, 0), "g", 1)
        self.assertAlmostEqual(frame.level, 0.35)
        self.assertAlmostEqual(frame.volume_level, 0.5)
        self.assertAlmostEqual(frame.values["mag_g"], 0.5)
        self.assertEqual(frame.values["x_g"], -0.3)
