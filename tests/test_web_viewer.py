import subprocess
import sys
import tempfile
import time
import unittest
from urllib.request import urlopen

import numpy as np


class WebViewerTests(unittest.TestCase):
    def test_late_tab_starts_at_current_sensor_value_even_if_source_pauses(self):
        launch = "from lib.web_viewer import run; raise SystemExit(run('soundview'))"
        with subprocess.Popen([sys.executable, "-c", launch, "--no-open"], stdin=subprocess.PIPE,
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE) as proc:
            try:
                proc.stdin.write(b"MSIG1 8000\n")
                proc.stdin.flush()
                path = proc.stderr.readline().decode().split("#")[0]
                for value in range(10):
                    proc.stdin.write(np.full(256, value / 10, dtype="<f4").tobytes())
                    proc.stdin.flush()
                    time.sleep(.032)
                with urlopen(path + "pcm", timeout=4) as response:
                    # The tab opens with stdin still open but paused. Its first
                    # sample must reflect the last touch, without another write.
                    self.assertAlmostEqual(np.frombuffer(response.read(4), "<f4")[0], .9)
                    proc.stdin.close()
                    response.read()
                self.assertEqual(proc.wait(timeout=4), 0)
            finally:
                if proc.poll() is None:
                    proc.terminate()

    def test_fast_file_waits_at_its_beginning(self):
        launch = "from lib.web_viewer import run; raise SystemExit(run('itunes-visualizer'))"
        with tempfile.TemporaryFile() as source:
            source.write(b"MSIG1 44100\n" + np.arange(160000, dtype="<f4").tobytes())
            source.seek(0)
            with subprocess.Popen([sys.executable, "-c", launch, "--no-open"], stdin=source,
                                  stdout=subprocess.PIPE, stderr=subprocess.PIPE) as proc:
                try:
                    path = proc.stderr.readline().decode().split("#")[0]
                    time.sleep(.15)
                    with urlopen(path + "pcm", timeout=4) as response:
                        np.testing.assert_array_equal(np.frombuffer(response.read(1024), "<f4"),
                                                      np.arange(256))
                finally:
                    proc.terminate()

    def test_two_tabs_receive_the_same_finite_stream(self):
        for name, rate, raw in [("soundview", 44100, True), ("itunes_visualizer", 62.5, False)]:
            with self.subTest(viewer=name):
                args = ["--no-open"]
                if raw:
                    args += ["--raw-input", "--rate", str(rate)]
                launch = f"from lib.web_viewer import {name}; raise SystemExit({name}())"
                with subprocess.Popen([sys.executable, "-c", launch, *args], stdin=subprocess.PIPE,
                                      stdout=subprocess.PIPE, stderr=subprocess.PIPE) as proc:
                    try:
                        samples = np.linspace(-.75, .5, 103, dtype="<f4")
                        if not raw:
                            proc.stdin.write(f"MSIG1 {rate}\n".encode())
                        proc.stdin.write(samples[:1].tobytes())
                        proc.stdin.flush()
                        url = proc.stderr.readline().decode().strip()
                        self.assertTrue(url.startswith("http://localhost:"))
                        path, viewer = url.split("#")
                        self.assertEqual(viewer, name.replace("_", "-"))
                        # Subscribe before releasing the rest of stdin, like two
                        # browsers finishing launch at different times.
                        with urlopen(path + "pcm", timeout=8) as first, urlopen(path + "pcm", timeout=8) as second:
                            proc.stdin.write(samples[1:].tobytes())
                            proc.stdin.close()
                            result = first.read()
                            self.assertEqual(result, second.read())
                        self.assertEqual(proc.wait(timeout=8), 0)
                        self.assertEqual(proc.stdout.read(), b"")
                        size = int(np.ceil(len(samples) * 44100 / rate))
                        expected = np.interp(np.arange(size) * rate / 44100, np.arange(len(samples)), samples)
                        np.testing.assert_allclose(np.frombuffer(result, dtype="<f4"), expected, atol=1e-6)
                    finally:
                        if proc.poll() is None:
                            proc.terminate()
