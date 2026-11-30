"""Regressions in pipe framing, timing, and sample-rate handling."""

import io
import json
import struct
import subprocess
import sys
import unittest

import numpy as np

from lib.signal_stream import FloatSignalReader, StreamFormatError, format_header, read_header


def run(module, args, payload):
    result = subprocess.run([sys.executable, "-m", module, *args], input=payload,
                            capture_output=True, timeout=5)
    if result.returncode:
        raise AssertionError(result.stderr.decode())
    return result


class StreamTests(unittest.TestCase):
    def test_header_round_trip(self):
        for rate in (0.5, 12.5, 800, 44100, 192000):
            with self.subTest(rate=rate):
                self.assertEqual(read_header(io.BytesIO(format_header(rate))), (rate, b""))
        for header in (b"MSIG1 nan\n", b"MSIG1 inf\n", b"MSIG1 800", b"MSIG1 0\n"):
            with self.assertRaises(StreamFormatError):
                read_header(io.BytesIO(header))

    def test_raw_sample_before_eof(self):
        payload = struct.pack("<f", 0.75)
        with subprocess.Popen([sys.executable, "-m", "volume_shift", "2", "--raw-input",
                               "--rate", "0.5", "--raw-output"],
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE) as p:
            import select
            try:
                p.stdin.write(payload)
                p.stdin.flush()
                self.assertTrue(select.select([p.stdout], [], [], 3)[0])
                self.assertEqual(p.stdout.read(4), struct.pack("<f", 1.5))
            finally:
                p.stdin.close()
                p.wait(timeout=3)

    def test_framed_and_raw_filters_match(self):
        samples = np.sin(np.arange(333) * 0.37).astype("<f4").tobytes()
        for module, args in (("volume_shift", ["2"]), ("frequency_shift", ["1.5"]),
                             ("bandpass", ["1", "50"])):
            with self.subTest(module=module):
                header = format_header(200.5)
                framed = run(module, args, header + samples).stdout
                raw = run(module, [*args, "--raw-input", "--rate", "200.5", "--raw-output"], samples).stdout
                self.assertEqual(framed, header + raw)
                self.assertEqual(len(raw), len(samples))

    def test_heartbeat_timestamps_are_chunk_independent(self):
        signal = np.sin(2 * np.pi * 2 * np.arange(2000) / 200).astype("<f4")
        rows = []
        for size in (80, 8192):
            result = run("heartbeat", ["--chunk-bytes", str(size), "--json"],
                         format_header(200) + signal.tobytes())
            rows.append([json.loads(line) for line in result.stdout.splitlines()])
        self.assertEqual(*rows)
        self.assertIsNone(rows[0][0]["bpm"])
        self.assertEqual(rows[0][-1]["bpm"], 120.0)
