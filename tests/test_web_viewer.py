import subprocess
import sys
import unittest
from urllib.request import urlopen

import numpy as np


class WebViewerTests(unittest.TestCase):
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
