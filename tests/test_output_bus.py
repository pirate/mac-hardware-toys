import json
import socket
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import Mock

from lib.hardware_output import HardwareOutput
from lib.output_bus import serve


class OutputBusTests(unittest.TestCase):
    def test_connections_sum_then_restore_and_survive_a_lost_writer(self):
        # Exercise actual UNIX connections, including a client that exits with
        # no close handshake, without changing the tester's display brightness.
        backend = HardwareOutput.__new__(HardwareOutput)
        backend.name, backend.info = "screen-brightness", {}
        backend.original, backend.last = 0.23, None
        backend.device, backend.stack = Mock(), Mock()
        writes = []
        backend.device.set.side_effect = lambda value: writes.append(value) or True
        with tempfile.TemporaryDirectory(dir="/tmp") as directory, socket.socket(socket.AF_UNIX) as listener:
            path = str(Path(directory, "test"))
            listener.bind(path)
            listener.listen()
            worker = threading.Thread(target=serve, args=(listener, lambda options: backend), daemon=True)
            worker.start()
            def connect():
                client = socket.socket(socket.AF_UNIX)
                client.connect(path)
                return client, client.makefile("rb")
            def send(pair, operation, value=None):
                client, reader = pair
                client.sendall(json.dumps([operation, value]).encode() + b"\n")
                self.assertTrue(json.loads(reader.readline())[0])
            def disconnect(pair):
                pair[1].close()
                pair[0].close()

            first, second = connect(), connect()
            try:
                for pair in (first, second):
                    send(pair, "open", {"restore": True})
                send(first, "write", .25)
                send(second, "write", .5)
                self.assertAlmostEqual(writes[-1], .75)
                send(first, "write", .85)
                self.assertEqual(writes[-1], 1)
                disconnect(first)
                send(second, "write", .5)
                send(second, "close")
                self.assertEqual(writes[-2:], [.5, .23])
            finally:
                disconnect(first)
                disconnect(second)
                worker.join(2)
            self.assertFalse(worker.is_alive())

    def test_device_limits_apply_after_adding_contributions(self):
        backend = HardwareOutput.__new__(HardwareOutput)
        backend._apply = Mock()
        for name, values, expected in [
            ("capslock-light", [True, False], 1),
            ("magsafe-led", [3, 1, 4], 4),
            ("fan-speed", [[2500, 3100], [2800, 3900]], [3300, 4500]),
        ]:
            backend.name = name
            backend.limits = ((2000, 6000), (2500, 6000))
            backend.render(values)
            backend._apply.assert_called_with(expected)
