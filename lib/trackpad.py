"""Trackpad touch and Force Touch actuator bindings, adapted from https://github.com/os6/nospeaker.

Uses the same private MultitouchSupport API and sine waveform dictionary.
See NOSPEAKER_LICENSE for the upstream MIT license.
"""

import ctypes as C
import math
import plistlib
import sys
from contextlib import contextmanager
from typing import Callable


MT_FRAMEWORK = "/System/Library/PrivateFrameworks/MultitouchSupport.framework/MultitouchSupport"


class _Contact(C.Structure):
    # MultitouchSupport returns an array of 96-byte records. Keep the full
    # stride so a lifted or hovering finger can be skipped in a multi-touch frame.
    _fields_ = [
        ("frame", C.c_int32), ("timestamp", C.c_double), ("identifier", C.c_int32),
        ("state", C.c_int32), ("finger_id", C.c_int32), ("hand_id", C.c_int32),
        ("x", C.c_float), ("y", C.c_float), ("velocity", C.c_float * 2),
        ("capacitance", C.c_float), ("pressure", C.c_float), ("remaining", C.c_byte * 40),
    ]


_FrameCallback = C.CFUNCTYPE(
    None, C.c_void_p, C.POINTER(_Contact), C.c_int32, C.c_double, C.c_int32,
)


def _touch_positions(contacts, count: int) -> dict[int, tuple[float, float]]:
    positions = {}
    if contacts:
        for i in range(count):
            contact = contacts[i]
            if contact.state not in (3, 4):  # make-touch and touching; ignore hover and release
                continue
            if math.isfinite(contact.x) and math.isfinite(contact.y):
                positions[contact.identifier] = (
                    max(0.0, min(1.0, contact.x)), max(0.0, min(1.0, contact.y)),
                )
    return positions


def trackpad_contacts(on_contact: Callable[[dict[int, tuple[float, float]]], None]):
    """Subscribe to normalized finger positions on the default multitouch device."""
    return _contact_frames(lambda contacts, count: on_contact(_touch_positions(contacts, count)))


def trackpad_pressures(on_pressure: Callable[[float, int], None]):
    """Sum the native pressure field across fingers actually touching the pad."""
    def receive(contacts, count):
        pressures = [c.pressure for c in contacts[:count] if c.state in (3, 4)
                     and math.isfinite(c.pressure) and c.pressure >= 0] if contacts else []
        on_pressure(sum(pressures), len(pressures))

    return _contact_frames(receive, require_force=True)


@contextmanager
def _contact_frames(on_frame, *, require_force=False):
    if sys.platform != "darwin":
        raise RuntimeError("trackpad input requires macOS")
    try:
        mt = C.CDLL(MT_FRAMEWORK)
        signatures = {
            "MTDeviceCreateDefault": ([], C.c_void_p),
            "MTRegisterContactFrameCallback": ([C.c_void_p, _FrameCallback], None),
            "MTUnregisterContactFrameCallback": ([C.c_void_p, _FrameCallback], None),
            "MTDeviceStart": ([C.c_void_p, C.c_int], C.c_int32),
            "MTDeviceStop": ([C.c_void_p], C.c_int32),
            "MTDeviceRelease": ([C.c_void_p], None),
        }
        if require_force:
            signatures["MTDeviceSupportsForce"] = ([C.c_void_p], C.c_bool)
        for name, (args, result) in signatures.items():
            fn = getattr(mt, name)
            fn.argtypes, fn.restype = args, result
    except (OSError, AttributeError) as exc:
        raise RuntimeError("trackpad input APIs are unavailable on this macOS version") from exc

    @_FrameCallback
    def receive(_device, contacts, count, _timestamp, _frame):
        # Copy coordinates before macOS reuses the native frame buffer.
        on_frame(contacts, count)

    device = mt.MTDeviceCreateDefault()
    if not device:
        raise RuntimeError("no trackpad found")
    try:
        if require_force and not mt.MTDeviceSupportsForce(device):
            raise RuntimeError("the default trackpad does not support Force Touch")
        mt.MTRegisterContactFrameCallback(device, receive)
        try:
            status = mt.MTDeviceStart(device, 0)
            if status:
                raise RuntimeError(f"could not start trackpad input (status {status})")
            yield
        finally:
            mt.MTUnregisterContactFrameCallback(device, receive)
            mt.MTDeviceStop(device)
    finally:
        mt.MTDeviceRelease(device)


class TrackpadController:
    """Open the first usable actuator, preferring the built-in trackpad."""

    def __init__(self) -> None:
        self._motor = None
        self._devices = None
        if sys.platform != "darwin":
            raise RuntimeError("trackpad vibration requires macOS and a Force Touch trackpad")
        try:
            self._mt = C.CDLL(MT_FRAMEWORK)
            self._cf = C.CDLL(
                "/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation"
            )
            self._bind()
        except (OSError, AttributeError) as exc:
            raise RuntimeError("required MultitouchSupport APIs are unavailable on this macOS version") from exc
        try:
            self._open()
        except BaseException:
            self.close()
            raise

    def _bind(self) -> None:
        signatures = {
            "MTDeviceCreateList": ([], C.c_void_p),
            "MTDeviceGetDeviceID": ([C.c_void_p, C.POINTER(C.c_uint64)], C.c_int32),
            "MTActuatorCreateFromDeviceID": ([C.c_uint64], C.c_void_p),
            "MTActuatorOpen": ([C.c_void_p], C.c_int32),
            "MTActuatorClose": ([C.c_void_p], C.c_int32),
            "MTActuationCreateFromDictionary": ([C.c_void_p, C.c_int32], C.c_void_p),
            "MTActuationActuate": (
                [C.c_void_p, C.c_void_p, C.c_uint32, C.c_float, C.c_float], C.c_int32
            ),
        }
        for name, (args, result) in signatures.items():
            fn = getattr(self._mt, name)
            fn.argtypes, fn.restype = args, result
        self._built_in = getattr(self._mt, "MTDeviceIsBuiltIn", None)
        if self._built_in is not None:
            self._built_in.argtypes, self._built_in.restype = [C.c_void_p], C.c_bool
        signatures = {
            "CFArrayGetCount": ([C.c_void_p], C.c_long),
            "CFArrayGetValueAtIndex": ([C.c_void_p, C.c_long], C.c_void_p),
            "CFDataCreate": ([C.c_void_p, C.c_char_p, C.c_long], C.c_void_p),
            "CFPropertyListCreateWithData": (
                [C.c_void_p, C.c_void_p, C.c_ulong, C.c_void_p, C.c_void_p], C.c_void_p
            ),
            "CFRelease": ([C.c_void_p], None),
        }
        for name, (args, result) in signatures.items():
            fn = getattr(self._cf, name)
            fn.argtypes, fn.restype = args, result

    def _open(self) -> None:
        self._devices = self._mt.MTDeviceCreateList()
        if not self._devices:
            raise RuntimeError("no trackpad found; connect a Force Touch trackpad")
        devices = []
        for i in range(self._cf.CFArrayGetCount(self._devices)):
            device = self._cf.CFArrayGetValueAtIndex(self._devices, i)
            if not device:
                continue
            device_id = C.c_uint64()
            if self._mt.MTDeviceGetDeviceID(device, C.byref(device_id)) == 0:
                built_in = bool(self._built_in and self._built_in(device))
                devices.append((built_in, device_id.value))
        for _, device_id in sorted(devices, key=lambda item: not item[0]):
            motor = self._mt.MTActuatorCreateFromDeviceID(device_id)
            if not motor:
                continue
            if self._mt.MTActuatorOpen(motor) == 0:
                self._motor = motor
                return
            self._cf.CFRelease(motor)
        raise RuntimeError("no usable haptic motor found; requires a Force Touch MacBook or Magic Trackpad 2 or newer")

    def play(self, *, frequency: float, duration: float, level: float) -> None:
        """Play a bounded sine burst; it expires even if the input pipe stalls."""
        self.play_tones([(frequency, level, duration)])

    def play_tones(self, tones: list[tuple[float, float, float]]) -> None:
        """Submit overlapping sine tones in one actuation, each with its own end time."""
        if not self._motor:
            raise RuntimeError("trackpad actuator is closed")
        offered = []
        for frequency, level, duration in tones:
            if not all(math.isfinite(v) for v in (frequency, duration, level)):
                raise ValueError("vibration parameters must be finite")
            if not 100 <= frequency <= 4000 or not 0 < duration <= 0.1:
                raise ValueError("frequency must be 100..4000 Hz and duration must be 0..0.1 seconds")
            if level > 0:
                offered.append((frequency, min(1.0, level), duration))
        if not offered:
            return
        total = sum(level for _, level, _ in offered)
        # The motor has one gain control. Relative amplitudes in the waveform
        # preserve quieter clients while the combined peak stays within range.
        partials = [{"Type": "Sine", "Amplitude": level / total, "DurationMS": duration * 1000,
                     "DelayMS": 0.0, "FrequencykHz": frequency / 1000}
                    for frequency, level, duration in offered]
        self._actuate(partials, min(1.0, total))

    def silence(self) -> None:
        # A disconnect can occur halfway through an already scheduled burst.
        # Replace it with a short silent waveform without closing the shared motor.
        self._actuate([{"Type": "Sine", "Amplitude": 1.0, "DurationMS": 1.0,
                        "DelayMS": 0.0, "FrequencykHz": 0.2}], 0.0)

    def _actuate(self, tones, level):
        shape = {
            "BaseWaveform": {"Type": "Gaussian", "Amplitude": 0.0,
                             "DurationMS": max(tone["DurationMS"] for tone in tones)},
            "Tones": tones,
        }
        payload = plistlib.dumps(shape)
        data = self._cf.CFDataCreate(None, payload, len(payload))
        if not data:
            raise RuntimeError("could not allocate trackpad waveform data")
        try:
            dictionary = self._cf.CFPropertyListCreateWithData(None, data, 0, None, None)
        finally:
            self._cf.CFRelease(data)
        if not dictionary:
            raise RuntimeError("could not create trackpad waveform dictionary")
        try:
            actuation = self._mt.MTActuationCreateFromDictionary(dictionary, 0)
        finally:
            self._cf.CFRelease(dictionary)
        if not actuation:
            raise RuntimeError("could not create trackpad actuation")
        try:
            result = self._mt.MTActuationActuate(actuation, self._motor, 0, level, 0.0)
            if result != 0:
                raise RuntimeError(f"trackpad actuation failed (status {result})")
        finally:
            self._cf.CFRelease(actuation)

    def close(self) -> None:
        if self._motor:
            self._mt.MTActuatorClose(self._motor)
            self._cf.CFRelease(self._motor)
            self._motor = None
        if self._devices:
            self._cf.CFRelease(self._devices)
            self._devices = None

    def __enter__(self) -> "TrackpadController":
        return self

    def __exit__(self, *_exc: object) -> None:
        self.close()
