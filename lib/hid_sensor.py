"""Read sensor-page HID input elements, sharing the device with macOS."""

import ctypes as C
import sys
from contextlib import ExitStack, contextmanager


@contextmanager
def sensor_elements(usages, *, name, collection=None, report_id=None):
    if sys.platform != "darwin":
        raise RuntimeError("requires macOS")
    ptr, index, uint = C.c_void_p, C.c_long, C.c_uint32
    cf = C.CDLL("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation")
    hid = C.CDLL("/System/Library/Frameworks/IOKit.framework/IOKit")
    from lib.capslock import _bind

    _bind(cf, {
        "CFArrayGetCount": ([ptr], index), "CFArrayGetValueAtIndex": ([ptr, index], ptr),
        "CFSetGetCount": ([ptr], index), "CFSetGetValues": ([ptr, C.POINTER(ptr)], None),
        "CFRelease": ([ptr], None),
    })
    _bind(hid, {
        "IOHIDManagerCreate": ([ptr, uint], ptr), "IOHIDManagerSetDeviceMatching": ([ptr, ptr], None),
        "IOHIDManagerCopyDevices": ([ptr], ptr), "IOHIDDeviceConformsTo": ([ptr, uint, uint], C.c_bool),
        "IOHIDDeviceCopyMatchingElements": ([ptr, ptr, uint], ptr),
        "IOHIDElementGetUsagePage": ([ptr], uint), "IOHIDElementGetUsage": ([ptr], uint),
        "IOHIDElementGetType": ([ptr], uint), "IOHIDElementGetReportID": ([ptr], uint),
        "IOHIDElementGetLogicalMin": ([ptr], index), "IOHIDElementGetLogicalMax": ([ptr], index),
        "IOHIDElementGetPhysicalMin": ([ptr], index), "IOHIDElementGetPhysicalMax": ([ptr], index),
        "IOHIDElementGetUnit": ([ptr], uint), "IOHIDElementGetUnitExponent": ([ptr], uint),
        "IOHIDDeviceOpen": ([ptr, uint], C.c_int32), "IOHIDDeviceClose": ([ptr, uint], C.c_int32),
        "IOHIDDeviceGetValue": ([ptr, ptr, C.POINTER(ptr)], C.c_int32),
        "IOHIDValueGetIntegerValue": ([ptr], index),
    })
    with ExitStack() as stack:
        manager = hid.IOHIDManagerCreate(None, 0)
        if not manager:
            raise RuntimeError("could not create HID manager")
        stack.callback(cf.CFRelease, manager)
        hid.IOHIDManagerSetDeviceMatching(manager, None)
        devices = hid.IOHIDManagerCopyDevices(manager)
        if not devices:
            raise RuntimeError(f"no {name} found")
        stack.callback(cf.CFRelease, devices)
        refs = (ptr * cf.CFSetGetCount(devices))()
        cf.CFSetGetValues(devices, refs)
        status = None
        for device in refs:
            if collection is not None and not hid.IOHIDDeviceConformsTo(device, 0x20, collection):
                continue
            elements = hid.IOHIDDeviceCopyMatchingElements(device, None, 0)
            if not elements:
                continue
            stack.callback(cf.CFRelease, elements)
            found = {}
            # All axes must come from input elements on the same device.
            # Feature reports also advertise sensor ranges but contain configuration.
            for i in range(cf.CFArrayGetCount(elements)):
                el = cf.CFArrayGetValueAtIndex(elements, i)
                if not 1 <= hid.IOHIDElementGetType(el) <= 4 or hid.IOHIDElementGetUsagePage(el) != 0x20:
                    continue
                if report_id is not None and hid.IOHIDElementGetReportID(el) != report_id:
                    continue
                usage = hid.IOHIDElementGetUsage(el)
                if usage in usages:
                    found.setdefault(usage, el)
            if len(found) != len(usages):
                continue
            status = hid.IOHIDDeviceOpen(device, 0)
            if status:
                continue
            stack.callback(hid.IOHIDDeviceClose, device, 0)

            def read(element):
                value = ptr()
                result = hid.IOHIDDeviceGetValue(device, element, C.byref(value))
                if result or not value:
                    raise RuntimeError(f"could not read {name} (IOKit {result & 0xffffffff:#x})")
                return hid.IOHIDValueGetIntegerValue(value)

            yield hid, [found[usage] for usage in usages], read
            return
        if status:
            raise RuntimeError(f"could not open {name} (IOKit {status & 0xffffffff:#x})")
        raise RuntimeError(f"no {name} found")
