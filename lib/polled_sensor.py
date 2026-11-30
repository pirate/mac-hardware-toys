"""Stream periodically sampled hardware readings through the common mono tone mapper."""

import queue
import sys
import threading
import time

from .sensor_tone import run_sensor_source, tone_config_from_args


class _PolledStream:
    def __init__(self, read, first, interval, cancel_read):
        self._reports = queue.Queue(maxsize=128)
        self._pending = None
        self._cancel_read = cancel_read
        self._reports.put((time.time(), first))
        self._stop = threading.Event()
        self._error = None

        def sample():
            # Slow driver calls must not stall the clock used to render audio blocks.
            while not self._stop.wait(interval):
                try:
                    frame = read()
                except Exception as exc:
                    self._error = exc
                    break
                # Bound buffered measurements when a downstream pipe stops reading.
                item = (time.time(), frame)
                try:
                    self._reports.put_nowait(item)
                except queue.Full:
                    try:
                        self._reports.get_nowait()
                    except queue.Empty:
                        pass
                    self._reports.put_nowait(item)

        self._thread = threading.Thread(target=sample, daemon=True)
        self._thread.start()

    def poll(self, timeout):
        if self._error is not None:
            raise self._error
        try:
            self._pending = self._reports.get(timeout=timeout)
        except queue.Empty:
            pass

    def pop_reports(self):
        if self._pending is not None:
            yield self._pending
            self._pending = None
        while True:
            try:
                yield self._reports.get_nowait()
            except queue.Empty:
                return

    def close(self):
        self._stop.set()
        if self._cancel_read is not None:
            self._cancel_read()
        self._thread.join()


def run_polled_sensor(sensor_name, args, read, *, interval=0.25, cancel_read=None):
    tone = tone_config_from_args(args)
    try:
        # Validate the first reading before writing any binary output.
        first = read()
        return run_sensor_source(
            sensor_name=sensor_name,
            stream=_PolledStream(read, first, interval, cancel_read),
            parse_report=lambda _ts, frame: frame,
            tone=tone,
            json_mode=args.json,
            raw=args.raw_output,
            initial_level=first.level,
        )
    except (AttributeError, OSError, ValueError, RuntimeError) as exc:
        print(f"{sensor_name}: {exc}", file=sys.stderr)
        return 1
