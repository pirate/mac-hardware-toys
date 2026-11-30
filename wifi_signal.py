#!/usr/bin/env python3
"""Map received Wi-Fi signal and noise in dBm to pitch and volume."""

import argparse
import ctypes as C
import sys
import time
from contextlib import contextmanager

from lib.bootstrap import maybe_reexec_venv

maybe_reexec_venv(__file__)


@contextmanager
def wifi_readings(required):
    if sys.platform != "darwin":
        raise RuntimeError("requires macOS CoreWLAN")
    C.CDLL("/System/Library/Frameworks/CoreWLAN.framework/CoreWLAN")
    objc = C.CDLL("/usr/lib/libobjc.A.dylib")
    ptr = C.c_void_p
    objc.objc_getClass.argtypes, objc.objc_getClass.restype = [C.c_char_p], ptr
    objc.sel_registerName.argtypes, objc.sel_registerName.restype = [C.c_char_p], ptr
    # macOS on ARM requires typed objc_msgSend calls, including scalar return values.
    send_id = C.CFUNCTYPE(ptr, ptr, ptr)(("objc_msgSend", objc))
    send_integer = C.CFUNCTYPE(C.c_long, ptr, ptr)(("objc_msgSend", objc))
    objc.objc_autoreleasePoolPush.argtypes, objc.objc_autoreleasePoolPush.restype = [], ptr
    objc.objc_autoreleasePoolPop.argtypes, objc.objc_autoreleasePoolPop.restype = [ptr], None
    cls = objc.objc_getClass(b"CWWiFiClient")
    if not cls:
        raise RuntimeError("CoreWLAN is unavailable")
    shared, interface, rssi, noise = map(objc.sel_registerName, (b"sharedWiFiClient", b"interface", b"rssiValue", b"noiseMeasurement"))
    scan = C.CFUNCTYPE(ptr, ptr, ptr, ptr, ptr)(("objc_msgSend", objc))
    scan_sel = objc.sel_registerName(b"scanForNetworksWithName:error:")
    enum_sel, next_sel = map(objc.sel_registerName, (b"objectEnumerator", b"nextObject"))
    last_scan = None
    scan_time = 0.0

    def metrics(device):
        return {"rssi": send_integer(device, rssi), "noise": send_integer(device, noise)}

    def valid(values):
        return all(-127 < values[name] < 0 for name in required)

    def read():
        nonlocal last_scan, scan_time
        pool = objc.objc_autoreleasePoolPush()
        try:
            client = send_id(cls, shared)
            device = send_id(client, interface)
            if not device:
                raise RuntimeError("Wi-Fi interface is unavailable")
            current = metrics(device)
            if valid(current):
                return "interface", current
            # An unassociated interface reports zero. Scanning can still measure nearby
            # access points, but repeated active scans interrupt traffic and take seconds.
            if last_scan is None or time.monotonic() - scan_time >= 10:
                candidates = []
                networks = scan(device, scan_sel, None, None)
                enumerator = send_id(networks, enum_sel)
                while network := send_id(enumerator, next_sel):
                    values = metrics(network)
                    if valid(values):
                        candidates.append(values)
                if not candidates:
                    raise RuntimeError("no Wi-Fi readings; check Wi-Fi power and Location Services access for network scans")
                last_scan = max(candidates, key=lambda values: values["rssi"])
                scan_time = time.monotonic()
            return "scan", last_scan
        finally:
            objc.objc_autoreleasePoolPop(pool)
    yield read


def main():
    from lib.polled_sensor import run_polled_sensor
    from lib.sensor_tone import SensorFrame, add_tone_output_args, normalize

    parser = argparse.ArgumentParser(allow_abbrev=False, description=__doc__)
    parser.add_argument("--pitch", choices=("rssi", "noise"), default="rssi", help="Pitch source (default: rssi).")
    parser.add_argument("--volume", choices=("rssi", "noise"), default="noise", help="Volume source (default: noise).")
    add_tone_output_args(parser)
    args = parser.parse_args()
    try:
        with wifi_readings({args.pitch, args.volume}) as measure:
            def read():
                source, values = measure()
                levels = {"rssi": normalize(values["rssi"], -95, -35), "noise": normalize(values["noise"], -105, -65)}
                data = {f"{k}_dbm": v for k, v in values.items() if -127 < v < 0}
                return SensorFrame(levels[args.pitch], {**data, "source": source}, levels[args.volume])

            return run_polled_sensor("wifi-signal", args, read, interval=0.5)
    except (OSError, RuntimeError, AttributeError) as exc:
        print(f"wifi-signal: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
