"""Combine active clients' sine bursts on the Force Touch actuator."""

import math
import time

from lib.trackpad import TrackpadController


class HapticOutput:
    info = {}

    def __init__(self, _options):
        self.controller = TrackpadController()
        self.events = {}
        self.end = 0.0

    def render(self, values):
        now = time.monotonic()
        current = {}
        tones = []
        for value in values:
            if not isinstance(value, list) or len(value) != 3 or not all(
                type(number) in (int, float) and math.isfinite(number) for number in value
            ):
                raise ValueError("expected a frequency, level, and duration for trackpad-vibration")
            frequency, level, duration = value
            if not (100 <= frequency <= 4000 and 0 <= level <= 1 and 0 < duration <= 0.1):
                raise ValueError("vibration requires 100..4000 Hz, 0..1 level, and up to 0.1 seconds")

            # The bus retains each client's decoded message until its next write.
            # Keep that object alive: even byte-identical consecutive pulses are
            # distinct events, whereas another client's write must not restart it.
            key = id(value)
            event = self.events.get(key)
            expiry = event[1] if event else now + duration
            current[key] = (value, expiry)
            remaining = min(duration, expiry - now)
            if level and remaining > 0:
                tones.append((frequency, level, remaining))
        if current.keys() == self.events.keys():
            return
        if tones:
            self.controller.play_tones(tones)
            self.end = now + max(duration for _, _, duration in tones)
        elif self.end > now:
            self.controller.silence()
            self.end = 0.0
        self.events = current

    def restore(self):
        # Normal pipe completion occurs after its final bounded burst expires.
        # Only an early disconnect needs a silent replacement.
        if self.end > time.monotonic():
            self.controller.silence()
        self.events.clear()
        self.end = 0.0

    def close(self):
        self.controller.close()
