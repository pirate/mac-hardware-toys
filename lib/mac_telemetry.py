"""Read Apple HID events and power telemetry from IOKit."""

import ctypes as C
from contextlib import ExitStack, contextmanager
import math
import plistlib
import sys

from .capslock import _bind

P, L, U = C.c_void_p, C.c_long, C.c_uint32


class IOKit:
    def __init__(self):
        if sys.platform != "darwin":
            raise RuntimeError("requires macOS")
        self.cf = C.CDLL("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation")
        self.io = C.CDLL("/System/Library/Frameworks/IOKit.framework/IOKit")
        _bind(self.cf, {
            "CFRelease": ([P], None),
            "CFArrayGetCount": ([P], L),
            "CFArrayGetValueAtIndex": ([P, L], P),
            "CFDataCreate": ([P, C.c_char_p, L], P),
            "CFDataGetLength": ([P], L),
            "CFDataGetBytePtr": ([P], P),
            "CFPropertyListCreateWithData": ([P, P, L, P, P], P),
            "CFPropertyListCreateData": ([P, P, L, L, P], P),
            "CFStringCreateWithCString": ([P, C.c_char_p, U], P),
            "CFDictionaryGetValue": ([P, P], P),
        })

    def keep(self, stack, ref, description):
        if not ref:
            raise RuntimeError(f"could not read {description}")
        stack.callback(self.cf.CFRelease, ref)
        return ref

    def string(self, stack, name):
        return self.keep(stack, self.cf.CFStringCreateWithCString(None, name.encode(), 0x08000100), name)

    def plist(self, ref):
        # CF serializes nested native dictionaries and strings without relying on PyObjC.
        with ExitStack() as stack:
            data = self.keep(stack, self.cf.CFPropertyListCreateData(None, ref, 200, 0, None), "IOKit property")
            return plistlib.loads(C.string_at(self.cf.CFDataGetBytePtr(data), self.cf.CFDataGetLength(data)))

    def array(self, ref):
        return (self.cf.CFArrayGetValueAtIndex(ref, i) for i in range(self.cf.CFArrayGetCount(ref)))

    @contextmanager
    def events(self, usage, event_type):
        io = self.io
        _bind(io, {
            "IOHIDEventSystemClientCreate": ([P], P),
            "IOHIDEventSystemClientSetMatching": ([P, P], None),
            "IOHIDEventSystemClientCopyServices": ([P], P),
            "IOHIDServiceClientCopyProperty": ([P, P], P),
            "IOHIDServiceClientCopyEvent": ([P, U, P, U], P),
            "IOHIDEventGetFloatValue": ([P, U], C.c_double),
        })
        with ExitStack() as stack:
            client = self.keep(stack, io.IOHIDEventSystemClientCreate(None), "HID event client")
            criteria = plistlib.dumps({"PrimaryUsagePage": 0xff00, "PrimaryUsage": usage})
            data = self.keep(stack, self.cf.CFDataCreate(None, criteria, len(criteria)), "matching data")
            matching = self.keep(stack, self.cf.CFPropertyListCreateWithData(None, data, 0, None, None), "matching dictionary")
            io.IOHIDEventSystemClientSetMatching(client, matching)
            services = self.keep(stack, io.IOHIDEventSystemClientCopyServices(client), "HID sensor services")
            key = self.string(stack, "Product")
            devices = []
            for service in self.array(services):
                product = io.IOHIDServiceClientCopyProperty(service, key)
                if product:
                    with ExitStack() as temp:
                        name = self.plist(self.keep(temp, product, "sensor name"))
                        devices.append((name, service))

            def read(fields, names=None):
                for name, service in devices:
                    if names is not None and name.casefold() not in names:
                        continue
                    event = io.IOHIDServiceClientCopyEvent(service, event_type, None, 0)
                    if event:
                        try:
                            values = [io.IOHIDEventGetFloatValue(event, (event_type << 16) + field) for field in fields]
                        finally:
                            self.cf.CFRelease(event)
                        if all(math.isfinite(value) for value in values):
                            yield name, values

            yield read

    @contextmanager
    def registry_property(self, service_class, name):
        _bind(self.io, {
            "IOServiceMatching": ([C.c_char_p], P),
            "IOServiceGetMatchingService": ([U, P], U),
            "IORegistryEntryCreateCFProperty": ([U, P, P, U], P),
            "IOObjectRelease": ([U], U),
        })
        with ExitStack() as stack:
            service = self.io.IOServiceGetMatchingService(0, self.io.IOServiceMatching(service_class.encode()))
            if not service:
                raise RuntimeError(f"{service_class} is unavailable")
            stack.callback(self.io.IOObjectRelease, service)
            key = self.string(stack, name)

            def read():
                with ExitStack() as temp:
                    prop = self.keep(temp, self.io.IORegistryEntryCreateCFProperty(service, key, None, 0), name)
                    return self.plist(prop)

            yield read

    @contextmanager
    def gpu_energy(self):
        """Read the GPU Energy counter; each returned value is in joules."""
        report = C.CDLL("/usr/lib/libIOReport.dylib")
        _bind(report, {
            "IOReportCopyChannelsInGroup": ([P, P, C.c_uint64, C.c_uint64, C.c_uint64], P),
            "IOReportCreateSubscription": ([P, P, C.POINTER(P), C.c_uint64, P], P),
            "IOReportCreateSamples": ([P, P, P], P),
            "IOReportChannelGetChannelName": ([P], P),
            "IOReportChannelGetUnitLabel": ([P], P),
            "IOReportSimpleGetIntegerValue": ([P, P], C.c_int64),
        })
        with ExitStack() as stack:
            group = self.string(stack, "Energy Model")
            channels = self.keep(stack, report.IOReportCopyChannelsInGroup(group, None, 0, 0, 0), "Energy Model channels")
            subscribed = P()
            sub = self.keep(stack, report.IOReportCreateSubscription(None, channels, C.byref(subscribed), 0, None), "GPU energy subscription")
            self.keep(stack, subscribed, "subscribed channels")
            key = self.string(stack, "IOReportChannels")

            def read():
                with ExitStack() as temp:
                    sample = self.keep(temp, report.IOReportCreateSamples(sub, subscribed, None), "GPU energy sample")
                    items = self.cf.CFDictionaryGetValue(sample, key)
                    if items:
                        total = 0
                        found = False
                        for item in self.array(items):
                            name = report.IOReportChannelGetChannelName(item)
                            if not name or self.plist(name) != "GPU Energy":
                                continue
                            unit = report.IOReportChannelGetUnitLabel(item)
                            scale = {"J": 1, "mJ": 1e-3, "uJ": 1e-6, "µJ": 1e-6, "nJ": 1e-9}.get(self.plist(unit)) if unit else None
                            if scale is None:
                                raise RuntimeError("unknown GPU Energy counter unit")
                            total += report.IOReportSimpleGetIntegerValue(item, None) * scale
                            found = True
                        if found:
                            return total
                    raise RuntimeError("GPU Energy counter is unavailable")

            yield read
