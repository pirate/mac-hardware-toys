"""Combine per-pipeline control values at the last step before each hardware write."""

from contextlib import ExitStack
import math
import time

from lib.hardware import (
    DisplayBrightnessController, FanSpeedController, launch_kbpulse_stdin,
    send_kbpulse_level, stop_kbpulse,
)


class HardwareOutput:
    def __init__(self, name, options):
        self.name = name
        self.stack = ExitStack()
        self.info = {}
        self.last = None
        self.original = None
        self.hold = False
        self.tick_interval = 0.65 if name == "keyboard-brightness" else None
        self.next_refresh = 0
        try:
            if name == "keyboard-brightness":
                self.fade_ms = max(0, int(options.get("fade_ms", 20)))
                self.device, error = launch_kbpulse_stdin(self.fade_ms, run_as_user=not options.get("as_root"))
                if self.device is None:
                    raise RuntimeError(error)
                self.stack.callback(stop_kbpulse, self.device, fade_ms=self.fade_ms, reset=False)
                self.original = 0
            elif name == "screen-brightness":
                self.device = DisplayBrightnessController()
                if not self.device.available:
                    raise RuntimeError("display brightness control is unavailable")
                self.info["backend"] = self.device.backend
                self.original = self.device.get()
            elif name == "fan-speed":
                self.device = FanSpeedController()
                if not self.device.available:
                    raise RuntimeError(self.device.diagnostic)
                self.stack.callback(self.device._close_applesmc)
                self.limits = self.device.limits()
                if not self.limits:
                    raise RuntimeError("could not read fan RPM limits")
                self.info.update(backend=self.device.backend, limits=self.limits)
            elif name in ("capslock-light", "magsafe-led"):
                if name == "capslock-light":
                    from lib.capslock import CapsLockLightController
                    device = CapsLockLightController.open()
                else:
                    from magsafe_led import MagSafeLED
                    device = MagSafeLED.open()
                self.device = self.stack.enter_context(device)
                self.original = self.device.get()
                self.last = self.original
            else:
                raise ValueError(f"unknown output {name}")
        except BaseException:
            self.stack.close()
            raise

    def render(self, values):
        if self.name == "fan-speed":
            # Add each fan's requested lift above idle, paying its mechanical
            # minimum once. Adding absolute RPM would double idle with two inputs.
            target = []
            for i, (low, high) in enumerate(self.limits):
                lift = sum(max(0, pair[i] - low) for pair in values)
                target.append(min(high, low + lift))
        elif self.name == "capslock-light":
            target = int(any(values))
        elif self.name == "magsafe-led":
            # A single indicator shows one color. Amber takes priority when
            # both colors are active; an unlit stream never masks a lit one.
            target = max(values)
        else:
            if not all(math.isfinite(v) for v in values):
                raise ValueError("brightness must be finite")
            target = max(0, min(1, sum(values)))
        self._apply(target)

    def _apply(self, value):
        if value == self.last:
            return
        if self.name == "keyboard-brightness":
            if not send_kbpulse_level(self.device, value):
                raise RuntimeError("keyboard backlight rejected the level")
            self.next_refresh = time.monotonic() + 0.7
        elif self.name == "fan-speed":
            if not self.device.set(*value):
                raise RuntimeError(self.device.diagnostic)
        elif self.name == "screen-brightness":
            if not self.device.set(value):
                raise RuntimeError("display rejected the brightness setting")
        else:
            self.device.set(value)
        self.last = value

    def restore(self):
        if self.name == "fan-speed":
            if not self.device.restore_auto():
                raise RuntimeError("could not restore automatic fan control")
            self.last = None
        elif self.original is not None:
            self._apply(self.original)

    def tick(self):
        # KBPulse needs periodic input to keep a persistent --set level applied.
        if self.name == "keyboard-brightness" and self.last and time.monotonic() >= self.next_refresh:
            if not send_kbpulse_level(self.device, self.last):
                raise RuntimeError("keyboard backlight stopped")
            self.next_refresh = time.monotonic() + 0.7

    def persist(self, value):
        self.hold = self.name == "keyboard-brightness" and value > 0

    def close(self):
        self.stack.close()
