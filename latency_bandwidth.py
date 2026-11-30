#!/usr/bin/env python3
"""Map round-trip latency to pitch and interface traffic to volume."""

import argparse
import ipaddress
import os
import re
import socket
import subprocess
import sys
import time

from lib.bootstrap import finite_float, maybe_reexec_venv

maybe_reexec_venv(__file__)


def command(*argv):
    result = subprocess.run(argv, capture_output=True, text=True, timeout=3, env={**os.environ, "LC_ALL": "C"})
    if result.returncode:
        raise RuntimeError(result.stderr.strip() or f"{argv[0].split('/')[-1]} failed")
    return result.stdout


def counters(interface):
    table = command("/usr/sbin/netstat", "-ibn", "-I", interface).splitlines()
    # Only the link-layer row is authoritative; IPv4/IPv6 rows repeat its counts.
    for row in table[1:]:
        fields = row.split()
        if len(fields) > 2 and fields[2].startswith("<Link#"):
            # Tunnel and loopback interfaces omit the address field in netstat output.
            header = table[0].split()
            if len(fields) == len(header) - 1:
                fields.insert(3, "")
            return int(fields[header.index("Ibytes")]), int(fields[header.index("Obytes")])
    raise RuntimeError(f"no byte counters for {interface}")


def main():
    from lib.polled_sensor import run_polled_sensor
    from lib.sensor_tone import SensorFrame, add_tone_output_args, normalize

    parser = argparse.ArgumentParser(allow_abbrev=False, description=__doc__)
    parser.add_argument("--host", help="Ping this host and measure its routed interface (default: local gateway).")
    parser.add_argument("--max-mbps", type=finite_float, default=100, help="Combined RX/TX Mbit/s at maximum volume (default: 100).")
    parser.add_argument("--max-latency-ms", type=finite_float, default=100, help="Round-trip time at minimum pitch (default: 100 ms).")
    metrics = ("latency", "bandwidth", "rx", "tx")
    parser.add_argument("--pitch", choices=metrics, default="latency", help="Pitch source (default: latency, faster replies sound higher).")
    parser.add_argument("--volume", choices=metrics, default="bandwidth", help="Volume source (default: bandwidth, measured RX + TX).")
    add_tone_output_args(parser)
    args = parser.parse_args()
    if args.max_mbps <= 0 or args.max_latency_ms <= 0:
        parser.error("--max-mbps and --max-latency-ms must be > 0")
    try:
        if args.host:
            address = socket.getaddrinfo(args.host, None, type=socket.SOCK_DGRAM)[0][4][0]
            route_type = "-inet6" if ":" in address else "-inet"
            route = command("/sbin/route", "-n", "get", route_type, address)
        else:
            try:
                route = command("/sbin/route", "-n", "get", "default")
            except RuntimeError:
                route = command("/sbin/route", "-n", "get", "-inet6", "default")
        properties = dict(line.strip().split(": ", 1) for line in route.splitlines() if ": " in line.strip())
        interface = properties.get("interface")
        host = address if args.host else properties.get("gateway")
        if not interface or not host:
            raise RuntimeError("no default gateway; select a reachable --host")
        try:
            ipaddress.ip_address(host)
        except ValueError:
            raise RuntimeError("route has no IP gateway; select a reachable --host") from None
        previous = counters(interface)
        sampled = time.monotonic()
        time.sleep(0.25)

        def read():
            nonlocal sampled, previous
            # Only one ICMP echo per reading; traffic volume uses actual interface counters.
            ping = "/sbin/ping6" if ":" in host else "/sbin/ping"
            try:
                options = ["-W", "500"] if ping == "/sbin/ping" else []
                reply = command(ping, "-n", "-c", "1", *options, host)
            except (RuntimeError, subprocess.TimeoutExpired):
                reply = ""
            match = re.search(r"time[=<]([\d.]+)\s*ms", reply)
            current, now = counters(interface), time.monotonic()
            rx, tx = (max(0, new - old) * 8e-6 / (now - sampled) for new, old in zip(current, previous))
            previous, sampled = current, now
            mbps = rx + tx
            data = {"interface": interface, "host": host, "rx_mbps": rx, "tx_mbps": tx, "mbps": mbps,
                    "reply": bool(match)}
            if match:
                data["latency_ms"] = float(match.group(1))
            levels = {
                "latency": 1 - normalize(data.get("latency_ms", args.max_latency_ms), 0, args.max_latency_ms),
                "bandwidth": normalize(mbps, 0, args.max_mbps),
                "rx": normalize(rx, 0, args.max_mbps),
                "tx": normalize(tx, 0, args.max_mbps),
            }
            return SensorFrame(levels[args.pitch], data, levels[args.volume])

        return run_polled_sensor("latency-bandwidth", args, read, interval=1)
    except (OSError, RuntimeError, ValueError, subprocess.SubprocessError) as exc:
        print(f"latency-bandwidth: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
