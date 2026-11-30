"""Access the built-in keyboard's Caps Lock LED through IOKit."""

import ctypes as C
import sys
from contextlib import ExitStack, contextmanager


def _bind(library, signatures):
    for name, (args, result) in signatures.items():
        fn = getattr(library, name)
        fn.argtypes, fn.restype = args, result


class CapsLockLightController:
    def __init__(self, hid, device, element):
        self._hid = hid
        self._device = device
        self._element = element

    @classmethod
    @contextmanager
    def open(cls):
        if sys.platform != "darwin":
            raise RuntimeError("capslock-light requires a Mac with a built-in Caps Lock LED")
        ptr, index, uint, status = C.c_void_p, C.c_long, C.c_uint32, C.c_int32
        cf = C.CDLL("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation")
        hid = C.CDLL("/System/Library/Frameworks/IOKit.framework/IOKit")
        _bind(cf, {
            "CFStringCreateWithCString": ([ptr, C.c_char_p, uint], ptr),
            "CFEqual": ([ptr, ptr], C.c_bool),
            "CFArrayGetCount": ([ptr], index),
            "CFArrayGetValueAtIndex": ([ptr, index], ptr),
            "CFSetGetCount": ([ptr], index),
            "CFSetGetValues": ([ptr, C.POINTER(ptr)], None),
            "CFRelease": ([ptr], None),
        })
        _bind(hid, {
            "IOHIDManagerCreate": ([ptr, uint], ptr),
            "IOHIDManagerSetDeviceMatching": ([ptr, ptr], None),
            "IOHIDManagerCopyDevices": ([ptr], ptr),
            "IOHIDDeviceConformsTo": ([ptr, uint, uint], C.c_bool),
            "IOHIDDeviceGetProperty": ([ptr, ptr], ptr),
            "IOHIDDeviceCopyMatchingElements": ([ptr, ptr, uint], ptr),
            "IOHIDElementGetUsagePage": ([ptr], uint),
            "IOHIDElementGetUsage": ([ptr], uint),
            "IOHIDElementGetType": ([ptr], uint),
            "IOHIDDeviceOpen": ([ptr, uint], status),
            "IOHIDDeviceClose": ([ptr, uint], status),
            "IOHIDDeviceGetValue": ([ptr, ptr, C.POINTER(ptr)], status),
            "IOHIDDeviceSetValue": ([ptr, ptr, ptr], status),
            "IOHIDValueCreateWithIntegerValue": ([ptr, ptr, C.c_uint64, index], ptr),
            "IOHIDValueGetIntegerValue": ([ptr], index),
        })
        with ExitStack() as stack:
            manager = hid.IOHIDManagerCreate(None, 0)
            if not manager:
                raise RuntimeError("could not create an IOKit HID manager")
            stack.callback(cf.CFRelease, manager)
            hid.IOHIDManagerSetDeviceMatching(manager, None)
            devices = hid.IOHIDManagerCopyDevices(manager)
            if not devices:
                raise RuntimeError("IOKit found no HID devices")
            stack.callback(cf.CFRelease, devices)

            product_key = cf.CFStringCreateWithCString(None, b"Product", 0x08000100)
            product_name = cf.CFStringCreateWithCString(
                None, b"Apple Internal Keyboard / Trackpad", 0x08000100
            )
            for value in (product_key, product_name):
                if value:
                    stack.callback(cf.CFRelease, value)
            if not product_key or not product_name:
                raise RuntimeError("could not create IOKit keyboard matching strings")
            device_refs = (ptr * cf.CFSetGetCount(devices))()
            cf.CFSetGetValues(devices, device_refs)

            for device in device_refs:
                # Several HID services share the laptop's keyboard product name.
                # Only the keyboard collection has the LED output element.
                if not hid.IOHIDDeviceConformsTo(device, 0x01, 0x06):
                    continue
                product = hid.IOHIDDeviceGetProperty(device, product_key)
                if not product or not cf.CFEqual(product, product_name):
                    continue
                elements = hid.IOHIDDeviceCopyMatchingElements(device, None, 0)
                if not elements:
                    continue
                stack.callback(cf.CFRelease, elements)
                for i in range(cf.CFArrayGetCount(elements)):
                    element = cf.CFArrayGetValueAtIndex(elements, i)
                    if not element:
                        continue
                    if (hid.IOHIDElementGetUsagePage(element),
                        hid.IOHIDElementGetUsage(element),
                        hid.IOHIDElementGetType(element)) != (0x08, 0x02, 129):  # LED, Caps Lock, output
                        continue
                    result = hid.IOHIDDeviceOpen(device, 0)
                    if result != 0:
                        raise RuntimeError(f"could not open the built-in keyboard (IOKit {result & 0xffffffff:#x})")
                    stack.callback(hid.IOHIDDeviceClose, device, 0)
                    controller = cls(hid, device, element)
                    # Reuse the two reports instead of allocating on each pulse.
                    controller._values = []
                    for state in (0, 1):
                        value = hid.IOHIDValueCreateWithIntegerValue(None, element, 0, state)
                        if not value:
                            raise RuntimeError("could not create the Caps Lock LED report")
                        stack.callback(cf.CFRelease, value)
                        controller._values.append(value)
                    yield controller
                    return
            raise RuntimeError("no Caps Lock LED output element found on the built-in keyboard")

    def get(self) -> bool:
        value = C.c_void_p()
        result = self._hid.IOHIDDeviceGetValue(self._device, self._element, C.byref(value))
        if result != 0 or not value:
            raise RuntimeError(f"could not read the Caps Lock LED (IOKit {result & 0xffffffff:#x})")
        return bool(self._hid.IOHIDValueGetIntegerValue(value))

    def set(self, state: bool) -> None:
        result = self._hid.IOHIDDeviceSetValue(
            self._device, self._element, self._values[int(state)]
        )
        if result != 0:
            raise RuntimeError(f"could not write the Caps Lock LED (IOKit {result & 0xffffffff:#x})")
        if self.get() != state:
            raise RuntimeError("the Caps Lock LED readback did not match the requested state")
