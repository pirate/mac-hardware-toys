"""Exercise independent subscribers and last-reader cleanup over real Unix sockets."""

import socket
import tempfile
import threading
import time
import unittest
from pathlib import Path

from lib.shared_sensor import serve


class SharedSensorTests(unittest.TestCase):
    def test_readers_disconnect_independently_and_release_socket(self):
        def measurements():
            while True:
                yield (time.monotonic_ns(),)
                time.sleep(0.005)

        with tempfile.TemporaryDirectory(dir="/tmp") as folder:
            address = Path(folder, "test.sock")
            listener = socket.socket(socket.AF_UNIX)
            listener.bind(str(address))
            listener.listen()
            clients = [socket.socket(socket.AF_UNIX) for _ in range(3)]
            with self.subTest("simultaneous readers"):
                for client in clients:
                    self.addCleanup(client.close)
                    client.settimeout(2)
                    client.connect(str(address))
                service = threading.Thread(target=serve, args=(listener, address, measurements), daemon=True)
                service.start()
                first = [int(client.recv(1024).splitlines()[0]) for client in clients]
                self.assertEqual(first, [first[0]] * len(clients))
            clients[0].close()
            clients[1].close()
            survivor = clients[-1]
            last = int(survivor.recv(1024).splitlines()[-1])
            self.assertGreater(last, first[-1])
            survivor.close()
            service.join(timeout=2)
            self.assertFalse(service.is_alive())
            self.assertFalse(address.exists())
