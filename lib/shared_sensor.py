"""Share one camera or headphone capture session among independent local readers."""

import errno
import fcntl
import os
from pathlib import Path
import selectors
import socket
import stat
import subprocess
import sys
import threading
from contextlib import contextmanager, ExitStack


def _socket_path(name):
    # Darwin limits Unix socket paths to 103 bytes. A per-user, mode-0700
    # directory keeps raw readings private and works across terminal sessions.
    directory = Path("/tmp") / f"mac-hardware-toys-sensors-{os.getuid()}"
    directory.mkdir(mode=0o700, exist_ok=True)
    status = directory.lstat()
    if status.st_uid != os.getuid() or stat.S_IMODE(status.st_mode) != 0o700 or not stat.S_ISDIR(status.st_mode):
        raise RuntimeError("invalid sensor socket directory ownership or permissions")
    if name != "airpods" and not (name.startswith("camera-") and name.removeprefix("camera-").isdigit()):
        raise ValueError("unknown sensor")
    return directory / f"{name}.sock"


@contextmanager
def _startup_lock(path):
    # Both last-reader shutdown and first-reader startup take this lock so a
    # retiring capture cannot unlink the next capture's socket.
    with path.with_suffix(".lock").open("ab") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        yield


@contextmanager
def shared_readings(name):
    path = _socket_path(name)
    with socket.socket(socket.AF_UNIX) as client:
        with _startup_lock(path):
            try:
                client.connect(str(path))
            except (FileNotFoundError, ConnectionRefusedError):
                path.unlink(missing_ok=True)
                with socket.socket(socket.AF_UNIX) as listener:
                    listener.bind(str(path))
                    listener.listen(socket.SOMAXCONN)
                    # Queue the first reader before starting the worker so it
                    # receives even an immediate native-device error.
                    client.connect(str(path))
                    subprocess.Popen(
                        [sys.executable, "-m", "lib.shared_sensor", name, str(listener.fileno())],
                        pass_fds=(listener.fileno(),), cwd=Path(__file__).resolve().parent.parent,
                        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                        start_new_session=True,
                    )
        with client.makefile("r") as stream:
            yield _Reader(client, stream)


class _Reader:
    def __init__(self, client, stream):
        self.client = client
        self.stream = stream

    def __call__(self):
        line = self.stream.readline()
        if not line.endswith("\n"):
            raise RuntimeError("sensor capture ended")
        if line.startswith("error "):
            raise RuntimeError(line[6:].strip())
        return tuple(map(float, line.split()))

    def cancel(self):
        # Wake a blocked native read before the tone renderer joins its thread.
        try:
            self.client.shutdown(socket.SHUT_RD)
        except OSError as exc:
            if exc.errno != errno.ENOTCONN:
                raise



def _capture(name):
    if name == "airpods":
        from lib.airpods import headphone_samples
        yield from headphone_samples()
    else:
        from camera_motion import camera_samples
        yield from camera_samples(int(name.split("-")[1]))


def serve(listener, path, samples):
    with listener, selectors.DefaultSelector() as events, ExitStack() as resources:
        socket_inode = path.stat().st_ino
        listener.setblocking(False)
        events.register(listener, selectors.EVENT_READ, "listener")
        source, publisher = socket.socketpair()
        resources.enter_context(source)
        events.register(source, selectors.EVENT_READ, "source")
        readers = {}

        def produce():
            # A blocked device or permission prompt must not prevent the capture
            # process from exiting after its last reader disappears.
            with publisher:
                try:
                    for values in samples():
                        publisher.sendall((" ".join(map(str, values)) + "\n").encode())
                except Exception as exc:
                    message = " ".join(str(exc).splitlines())[:1024]
                    try:
                        publisher.sendall(f"error {message}\n".encode())
                    except OSError:
                        pass

        def accept_readers():
            while True:
                try:
                    client, _ = listener.accept()
                except BlockingIOError:
                    return
                client.setblocking(False)
                readers[client] = b""
                events.register(client, selectors.EVENT_READ, "reader")

        def drop(client):
            events.unregister(client)
            del readers[client]
            client.close()

        pending = b""
        accept_readers()
        worker = threading.Thread(target=produce, daemon=True)
        worker.start()
        try:
            while True:
                for key, _ in events.select():
                    if key.data == "listener":
                        accept_readers()
                    elif key.data == "reader":
                        # Clients only receive. Read readiness signals a close.
                        if key.fileobj in readers:
                            drop(key.fileobj)
                    else:
                        block = source.recv(65536)
                        if not block:
                            return
                        pending += block
                        complete, sep, pending = pending.rpartition(b"\n")
                        if not sep:
                            continue
                        message = complete + sep
                        for client in list(readers):
                            try:
                                # One stalled pipeline must never hold up a faster
                                # one. Drop whole readings when its buffer is full.
                                packet = readers[client] or message
                                sent = client.send(packet)
                                # Complete a partially sent line on the next
                                # update so dropping a sample cannot corrupt it.
                                if sent and sent < len(packet) and packet[sent - 1] != 10:
                                    readers[client] = packet[sent:packet.index(b"\n", sent) + 1]
                                else:
                                    readers[client] = b""
                            except BlockingIOError:
                                pass
                            except OSError:
                                drop(client)
                if not readers:
                    with _startup_lock(path):
                        accept_readers()
                        if not readers:
                            path.unlink(missing_ok=True)
                            return
        finally:
            for client in list(readers):
                drop(client)
            with _startup_lock(path):
                # An immediate hardware error also closes the listener. A new
                # worker may already own this name after normal idle shutdown.
                if path.exists() and path.stat().st_ino == socket_inode:
                    path.unlink()


if __name__ == "__main__":
    sensor = sys.argv[1]
    serve(socket.socket(fileno=int(sys.argv[2])), _socket_path(sensor), lambda: _capture(sensor))
