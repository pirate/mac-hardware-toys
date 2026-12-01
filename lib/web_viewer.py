"""Feed a browser visualizer from the toolkit's mono stream."""

import argparse
from collections import deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import secrets
import select
import subprocess
import sys
import threading
import time

import numpy as np

from lib.dsp import LinearResampler
from lib.signal_stream import FloatSignalReader, add_raw_input_args, is_tty_stdin, stream_command


RATE = 44100
BLOCK = 512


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
    disable_nagle_algorithm = True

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
        files = {
            "": ("viewer.html", "text/html; charset=utf-8"),
            "viewer.js": ("viewer.js", "text/javascript"),
            "spectrum.js": ("spectrum.js", "text/javascript"),
        }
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
        self.send_header("X-Content-Type-Options", "nosniff")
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


def start_chunks(reader, connected):
    """Keep stdin flowing while the renderer opens, preserving the start of files."""
    source = reader.iter_chunks()
    history = deque()
    buffered = 0
    waited = 0.0
    waits = 0
    for chunk in source:
        history.append(chunk)
        buffered += chunk.nbytes
        # Check the producer's clock after draining any data already in the
        # kernel pipe. Measuring from process launch mistakes that initial
        # backlog for a fast file and can replay seconds of stale touches.
        if not connected.is_set() and not select.select([reader.stream], [], [], 0)[0]:
            begin = time.monotonic()
            while not connected.is_set() and not select.select([reader.stream], [], [], .015)[0]:
                pass
            delay = time.monotonic() - begin
            if delay > .001:
                waits += 1
                waited += delay
        live = waits >= 3 and waited >= .075
        if buffered >= 512 * 1024:
            if not live:
                connected.wait()
                break
            while buffered >= 512 * 1024:
                buffered -= history.popleft().nbytes
        if connected.is_set():
            if live:
                yield chunk[-max(1, round(reader.sample_rate * BLOCK / RATE)):]
                history.clear()
                yield from source
                return
            break
    if history:
        connected.wait()
        yield from history
        history.clear()
    yield from source


def open_browser(name, url):
    try:
        subprocess.run(["open", url], check=True, stdout=subprocess.DEVNULL)
    except (OSError, subprocess.CalledProcessError) as exc:
        print(f"{name}: could not open browser: {exc}", file=sys.stderr)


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
        if reader.sample_rate == RATE:
            for samples in source:
                for start in range(0, len(samples), BLOCK):
                    yield samples[start:start + BLOCK]
            return
        for samples in source:
            yield from converter.blocks(samples, block_size=BLOCK)
        yield from converter.blocks(np.empty(0), block_size=BLOCK, final=True)

    with ViewerServer() as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        url = f"http://localhost:{server.server_port}{server.path}#{name}"
        print(url, file=sys.stderr, flush=True)
        try:
            if not args.no_open:
                # A cold browser launch must not prevent draining the sensor pipe.
                threading.Thread(target=open_browser, args=(name, url), daemon=True).start()
            source = start_chunks(reader, server.connected)
            deadline = None
            before_read = time.monotonic()
            for frame in chunks(source):
                ready = time.monotonic()
                # Live producers already pace their writes. Read the next block
                # before sleeping; only fast files should run ahead of this clock.
                # A genuine input pause starts a fresh timeline on resumption.
                if deadline is None or (ready - before_read > .03 and ready > deadline):
                    deadline = ready
                # A live write already contains a block of elapsed audio. Allow
                # that block through immediately while pacing file playback.
                delay = deadline - ready - BLOCK / RATE
                if delay > 0:
                    time.sleep(delay)
                server.publish(frame)
                deadline += len(frame) / RATE
                before_read = time.monotonic()
        finally:
            server.finish()
            server.shutdown()
    return 0


def soundview():
    return run("soundview")


def itunes_visualizer():
    return run("itunes-visualizer")
