"""Check tuning, resampling and EOF behavior through the installed CLI modules."""

import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np

from lib.signal_stream import format_header


def run(command, *args, data):
    result = subprocess.run([sys.executable, "-m", command, *args], input=data,
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=5)
    if result.returncode:
        raise AssertionError(result.stderr.decode())
    return result.stdout


class PipelineTests(unittest.TestCase):
    def test_mix_fractional_rates_align_and_continue_after_eof(self):
        low = np.array([1, -1, 1], dtype="<f4")
        high = np.full(12, 0.5, dtype="<f4")
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder, "short.msig")
            path.write_bytes(format_header(2.5) + low.tobytes())
            output = run("mix", "-", str(path), data=format_header(7.5) + high.tobytes())
        header, payload = output.split(b"\n", 1)
        self.assertEqual(header, b"MSIG1 7.5")
        expected = high.copy()
        expected[:9] += np.interp(np.arange(9) / 3, np.arange(3), low)
        np.testing.assert_allclose(np.frombuffer(payload, "<f4"), expected / 2, atol=1e-6)

    def test_mix_one_sample_and_empty_raw_inputs(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder, "one.raw")
            path.write_bytes(np.array([0.5], dtype="<f4").tobytes())
            result = run("mix", "--raw-input", "--rate", "19.2", "--raw-output", str(path), "-", data=b"")
            self.assertEqual(np.frombuffer(result, "<f4").tolist(), [0.25])

    def test_both_chord_notes_snap_to_selected_scale(self):
        rate = 8000
        t = np.arange(rate + 19) / rate
        chord = (0.3 * np.sin(2*np.pi*334*t) + 0.4 * np.sin(2*np.pi*511*t)).astype("<f4")
        output = run("autotune", "--scale", "pentatonic", "--root", "Bb",
                     "--raw-input", "--rate", str(rate), data=chord.tobytes())
        header, payload = output.split(b"\n", 1)
        self.assertEqual(header, b"MSIG1 8000")
        tuned = np.frombuffer(payload, "<f4")
        self.assertEqual(len(tuned), len(chord))
        steady = tuned[1000:7000]
        spectrum = abs(np.fft.rfft(steady * np.hanning(len(steady)), n=rate))
        for lo, hi, target in [(270, 375, 349.23), (460, 550, 523.25)]:
            peak = lo + np.argmax(spectrum[lo:hi])
            self.assertAlmostEqual(peak, target, delta=1.5)
            self.assertGreater(spectrum[peak], 100)

    def test_dry_stream_and_short_eof(self):
        samples = np.random.default_rng(478).normal(size=1031).astype("<f4")
        for n in [0, 1, 2, 1031]:
            payload = samples[:n].tobytes()
            framed = format_header(11025.5) + payload
            self.assertEqual(run("autotune", "--strength", "0", data=framed), framed)
            result = run("autotune", "--raw-output", data=framed)
            self.assertEqual(len(result), len(payload))
