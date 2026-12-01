"""Feed a browser visualizer from the toolkit's mono stream."""

import argparse
from collections import deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from itertools import chain
from pathlib import Path
import secrets
import subprocess
import sys
import threading
import time

import numpy as np

from lib.dsp import LinearResampler
from lib.signal_stream import FloatSignalReader, add_raw_input_args, group_frames, is_tty_stdin, stream_command


RATE = 44100
BLOCK = 1024


class ViewerServer(ThreadingHTTPServer):
    def __init__(self):
        self.path = f"/{secrets.token_urlsafe(24)}/"
        self.condition = threading.Condition()
        self.connected = threading.Event()
        self.clients = 0
        self.finished = False
        self.sequence = 0
        # A slow tab can rejoin at the live edge without holding up other tabs.
        self.blocks = deque(maxlen=8)
        super().__init__(("127.0.0.1", 0), ViewerRequest)

    def publish(self, samples):
        with self.condition:
            self.blocks.append(samples.astype("<f4", copy=False).tobytes())
            self.sequence += 1
            self.condition.notify_all()

    def finish(self):
        with self.condition:
            self.finished = True
            self.condition.notify_all()
            self.condition.wait_for(lambda: self.clients == 0, timeout=2)


class ViewerRequest(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass  # stderr is reserved for the URL and actionable errors.

    def do_GET(self):
        server = self.server
        if self.headers.get("Host") != f"localhost:{server.server_port}" or not self.path.startswith(server.path):
            self.send_error(404)
            return
        path = self.path[len(server.path):]
        if path == "pcm":
            self.stream_pcm()
            return
        files = {"": ("viewer.html", "text/html; charset=utf-8"), "viewer.js": ("viewer.js", "text/javascript")}
        if path not in files:
            self.send_error(404)
            return
        filename, mime = files[path]
        data = Path(__file__).with_name(filename).read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Referrer-Policy", "no-referrer")
        self.end_headers()
        self.wfile.write(data)

    def stream_pcm(self):
        server = self.server
        self.send_response(200)
        self.send_header("Content-Type", "application/octet-stream")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.connection.settimeout(2)
        with server.condition:
            cursor = server.sequence
            server.clients += 1
            server.connected.set()
        try:
            while True:
                with server.condition:
                    server.condition.wait_for(lambda: server.sequence > cursor or server.finished)
                    if cursor == server.sequence:
                        return
                    cursor = max(cursor, server.sequence - len(server.blocks))
                    block = server.blocks[cursor - server.sequence]
                    cursor += 1
                self.wfile.write(block)
        except OSError:
            pass  # Closing or reloading a tab releases only that reader.
        finally:
            with server.condition:
                server.clients -= 1
                server.condition.notify_all()


@stream_command
def run(name):
    parser = argparse.ArgumentParser(prog=name, description=f"Watch a mono stream in {name} in a new browser tab.")
    add_raw_input_args(parser)
    parser.add_argument("--no-open", action="store_true", help="Print the viewer URL without opening the browser.")
    args = parser.parse_args()
    if is_tty_stdin():
        parser.error("pipe a mono stream into this command")
    try:
        reader = FloatSignalReader.from_stdin(raw=args.raw_input, sample_rate=args.rate)
    except EOFError:
        return 0
    converter = LinearResampler(reader.sample_rate, RATE)

    def chunks(source):
        for samples in source:
            yield from converter.blocks(samples)
        yield from converter.blocks(np.empty(0), final=True)

    with ViewerServer() as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        url = f"http://localhost:{server.server_port}{server.path}#{name}"
        print(url, file=sys.stderr, flush=True)
        try:
            if not args.no_open:
                try:
                    subprocess.run(["open", url], check=True, stdout=subprocess.DEVNULL)
                except (OSError, subprocess.CalledProcessError) as exc:
                    print(f"{name}: could not open browser: {exc}", file=sys.stderr)
            # The first browser requests PCM after initializing the renderer.
            # Backpressure keeps even a one-frame file until it can be displayed.
            source = reader.iter_chunks()
            first = next(source, None)
            if first is None:
                return 0
            server.connected.wait()
            deadline = time.monotonic()
            for frame in group_frames(chunks(chain((first,), source)), BLOCK):
                server.publish(frame)
                deadline = max(deadline + len(frame) / RATE, time.monotonic())
                time.sleep(max(0, deadline - time.monotonic()))
        finally:
            server.finish()
            server.shutdown()
    return 0


def soundview():
    return run("soundview")


def itunes_visualizer():
    return run("itunes-visualizer")
