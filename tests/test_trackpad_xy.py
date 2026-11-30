import ctypes
import unittest

import numpy as np

from lib.sensor_tone import ToneConfig, ToneMapper, ToneSynth
from lib.trackpad import _Contact, _touch_positions
from trackpad_xy import TrackpadTones


class TrackpadXYTests(unittest.TestCase):
    def test_contact_frame_skips_hover_and_release(self):
        self.assertEqual(ctypes.sizeof(_Contact), 96)
        self.assertEqual((_Contact.state.offset, _Contact.x.offset, _Contact.y.offset), (20, 32, 36))
        contacts = (_Contact * 4)()
        contacts[0].state = 2
        contacts[1].state = 5
        contacts[2].state, contacts[2].x, contacts[2].y = 4, 0.75, 0.25
        contacts[2].identifier = 13
        contacts[3].state, contacts[3].identifier = 3, 9
        self.assertEqual(_touch_positions(contacts, 4), {13: (0.75, 0.25), 9: (0.0, 0.0)})
        self.assertEqual(_touch_positions(contacts, 2), {})
        self.assertEqual(_touch_positions(None, 0), {})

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

    def test_many_simultaneous_frequencies_reorder_and_release(self):
        rate = 8000
        synth = TrackpadTones(ToneMapper(ToneConfig(rate, 100, 1700, 0.0, 1.0)))
        positions = {i: (i / 16, 1.0) for i in range(17)}
        # Every contact has a distinct FFT bin, including counts beyond ten.
        for active in [positions, dict(reversed(positions.items())), {3: positions[3]}, {}]:
            transition = synth.render(active, frames=80)
            self.assertLessEqual(abs(transition).max(), 1.000001)
            samples = synth.render(active, frames=rate)
            bins = np.flatnonzero(abs(np.fft.rfft(samples)) / rate > 0.001)
            self.assertEqual(list(bins), sorted(100 + i * 100 for i in active))
            self.assertLessEqual(abs(samples).max(), 1.000001)
            self.assertEqual(set(synth.voices), set(active))
