import ctypes
import unittest

import numpy as np

from lib.sensor_tone import ToneConfig, ToneMapper, ToneSynth
from lib.trackpad import _Contact, _first_touch


class TrackpadXYTests(unittest.TestCase):
    def test_contact_frame_skips_hover_and_release(self):
        self.assertEqual(ctypes.sizeof(_Contact), 96)
        self.assertEqual((_Contact.state.offset, _Contact.x.offset, _Contact.y.offset), (20, 32, 36))
        contacts = (_Contact * 3)()
        contacts[0].state = 2
        contacts[1].state = 5
        contacts[2].state, contacts[2].x, contacts[2].y = 4, 0.75, 0.25
        self.assertEqual(_first_touch(contacts, 3), (0.75, 0.25))
        self.assertIsNone(_first_touch(contacts, 2))
        self.assertIsNone(_first_touch(None, 0))

    def test_independent_pitch_and_volume_in_mono_samples(self):
        rate = 8000
        mapper = ToneMapper(ToneConfig(rate, 100, 900, 0.1, 0.9))
        synth = ToneSynth(mapper=mapper, sample_rate=rate, initial_amp=0.0)
        for x, y, hz, volume in [(0, 1, 100, 0.9), (1, 1, 900, 0.9), (1, 0, 900, 0.1)]:
            target = mapper.map(x, y)
            synth.render_tone(*target, frames=80)
            samples = synth.render_tone(*target, frames=rate)
            self.assertEqual(np.argmax(abs(np.fft.rfft(samples))), hz)
            self.assertAlmostEqual(np.sqrt(2 * np.mean(samples ** 2)), volume, places=5)
        synth.render_tone(hz, 0.0, frames=80)
        self.assertFalse(synth.render_tone(hz, 0.0, frames=80).any())
