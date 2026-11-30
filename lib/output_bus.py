"""Share a physical output between local commands. Each socket owns one contribution."""

import fcntl
import hashlib
import json
import os
from pathlib import Path
import selectors
import socket
import stat
import subprocess
import sys
import time


def _directory():
    # Hardware commands can run under sudo. Never consume a socket or lock from
    # a directory owned by another user, even when that user launched the shell.
    directory = Path(f"/tmp/mac-hardware-toys-out-{os.geteuid()}")
    directory.mkdir(mode=0o700, exist_ok=True)
    info = directory.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.geteuid() or info.st_mode & 0o077:
        raise RuntimeError(f"unsafe output socket directory: {directory}")
    return directory


def _line(payload):
    return json.dumps(payload, allow_nan=False, separators=(",", ":")).encode() + b"\n"


def _connect(name, scope):
    directory = _directory()
    key = hashlib.sha256(f"{name}/{scope}".encode()).hexdigest()[:20]
    address = str(directory / (key + ".sock"))
    with (directory / (key + ".lock")).open("a+b") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        client = socket.socket(socket.AF_UNIX)
        try:
            client.connect(address)
        except (FileNotFoundError, ConnectionRefusedError):
            Path(address).unlink(missing_ok=True)
            # Bind before starting the child. Simultaneous first writers connect
            # to the same listener while it is still loading the hardware driver.
            with socket.socket(socket.AF_UNIX) as listener:
                listener.bind(address)
                listener.listen(32)
                subprocess.Popen([sys.executable, "-m", "lib.output_bus", name, str(listener.fileno())],
                                 cwd=Path(__file__).resolve().parent.parent,
                                 pass_fds=(listener.fileno(),), start_new_session=True,
                                 stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                client.connect(address)
        return client


class OutputError(RuntimeError):
    """A shared device rejected a command."""


class Output:
    def __init__(self, name, *, scope="", restore=True, **options):
        self.name = name
        self.client = None
        for attempt in range(2):
            self.client = _connect(name, scope)
            self.reader = self.client.makefile("rb")
            try:
                self.info = self._call("open", {"restore": restore, **options})
                break
            except (EOFError, ConnectionError):
                # The previous listener may have reached its idle deadline just
                # as a new pipeline connected. Only the handshake can be replayed.
                self._disconnect()
                if attempt:
                    raise RuntimeError(f"{name}: output process stopped during startup")
            except BaseException:
                self._disconnect()
                raise

    def _call(self, operation, value):
        self.client.sendall(_line([operation, value]))
        line = self.reader.readline()
        if not line:
            raise EOFError(f"{self.name}: output closed")
        ok, result = json.loads(line)
        if not ok:
            raise OutputError(result)
        return result

    def _send(self, operation, value):
        try:
            self._call(operation, value)
        except (EOFError, ConnectionError) as exc:
            raise OutputError("shared output closed") from exc

    def write(self, value):
        self._send("write", value)

    def push(self, value):
        self._send("push", value)

    def set(self, value):
        """Set the value to keep after streamed contributions end."""
        self._send("set", value)

    def disconnected(self):
        import select
        if not select.select([self.client], [], [], 0)[0]:
            return False
        return not self.client.recv(1, socket.MSG_PEEK)

    def _disconnect(self):
        self.reader.close()
        self.client.close()
        self.client = None

    def close(self):
        if self.client is not None:
            try:
                self._call("close", None)
            except (EOFError, ConnectionError):
                pass
            finally:
                self._disconnect()

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.close()


def open_backend(name, options):
    if name == "screen-color":
        from screen_color import open_screen_output
        return open_screen_output(options)
    if name == "trackpad-vibration":
        from lib.haptics_output import HapticOutput
        return HapticOutput(options)
    if name == "visualizer":
        from visualizer import open_visualizer_output
        return open_visualizer_output(options)
    from lib.hardware_output import HardwareOutput
    return HardwareOutput(name, options)


def serve(listener, backend_factory):
    selector = selectors.DefaultSelector()
    selector.register(listener, selectors.EVENT_READ)
    clients = {}
    backend = None
    baseline = None
    idle_since = time.monotonic()

    def render():
        values = [state["value"] for state in clients.values() if state["value"] is not None]
        if values:
            backend.render(values)
        elif baseline is not None:
            backend.render([baseline])
        else:
            backend.restore()

    def remove(conn):
        nonlocal baseline, idle_since
        state = clients.pop(conn, None)
        if state is None:
            return
        try:
            if backend is not None and state["opened"]:
                if hasattr(backend, "remove"):
                    backend.remove(conn.fileno())
                if state["value"] is not None:
                    if not state["restore"]:
                        baseline = state["value"]
                    render()
        finally:
            selector.unregister(conn)
            if not clients:
                idle_since = time.monotonic()

    def dispatch(conn, state, operation, value):
        nonlocal backend, baseline
        if operation == "open" and not state["opened"]:
            if backend is None:
                backend = backend_factory(value)
            state.update(opened=True, restore=value["restore"])
            return backend.info
        if not state["opened"]:
            raise ValueError("open the output first")
        if operation == "write":
            state["value"] = value
            render()
        elif operation == "set":
            baseline = value
            if hasattr(backend, "persist"):
                backend.persist(value)
            render()
        elif operation == "push":
            backend.push(conn.fileno(), value)
        elif operation == "close":
            remove(conn)
        else:
            raise ValueError("unknown output operation")

    try:
        while True:
            if not clients and time.monotonic() - idle_since > 0.75 and not (
                    backend and getattr(backend, "hold", False)):
                return
            # Hardware updates are socket-driven. Only GUI/event backends and
            # the keyboard's persistent hold need a periodic wake-up.
            timeout = getattr(backend, "tick_interval", .01) if hasattr(backend, "tick") else None
            if not clients and not getattr(backend, "hold", False):
                remaining = max(0, idle_since + .75 - time.monotonic())
                timeout = remaining if timeout is None else min(timeout, remaining)
            for key, _ in selector.select(timeout):
                conn = key.fileobj
                if conn is listener:
                    peer, _ = listener.accept()
                    peer.setblocking(False)
                    clients[peer] = {"opened": False, "restore": True, "value": None, "buffer": bytearray()}
                    selector.register(peer, selectors.EVENT_READ)
                    continue
                state = clients[conn]
                try:
                    chunk = conn.recv(65536)
                    if not chunk:
                        remove(conn)
                        conn.close()
                        continue
                    buffer = state["buffer"]
                    buffer.extend(chunk)
                    if len(buffer) > 2**20:
                        raise ValueError("output message too large")
                    while b"\n" in buffer:
                        line, _, rest = buffer.partition(b"\n")
                        buffer[:] = rest
                        operation, value = json.loads(line)
                        result = dispatch(conn, state, operation, value)
                        conn.sendall(_line([True, result]))
                        if operation == "close":
                            conn.close()
                            break
                except Exception as exc:
                    try:
                        conn.sendall(_line([False, str(exc)]))
                    except OSError:
                        pass
                    try:
                        remove(conn)
                    finally:
                        conn.close()
            if backend and hasattr(backend, "tick"):
                backend.tick()
    finally:
        for conn in list(clients):
            conn.close()
        if backend:
            try:
                if clients:
                    if baseline is None:
                        backend.restore()
                    else:
                        backend.render([baseline])
            finally:
                backend.close()
        selector.close()


if __name__ == "__main__":
    name, descriptor = sys.argv[1:]
    import signal
    def stop(_signal, _frame):
        raise SystemExit
    signal.signal(signal.SIGTERM, stop)
    with socket.socket(fileno=int(descriptor)) as server:
        address = Path(server.getsockname())
        original = address.stat()
        try:
            serve(server, lambda options: open_backend(name, options))
        finally:
            # An arriving writer may already have replaced a failed listener.
            # Only unlink our own socket, under the same lock used at startup.
            with address.with_suffix(".lock").open("a+b") as lock:
                fcntl.flock(lock, fcntl.LOCK_EX)
                server.close()
                if address.exists() and os.path.samestat(address.stat(), original):
                    address.unlink()
