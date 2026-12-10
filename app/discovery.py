"""Discovery of Aerohive access points.

Two mechanisms are combined:

* **Passive**: every HiveOS AP broadcasts AMRP frames (IEEE 802.3 + SNAP with
  the Aerohive OUI 00:19:77) every few seconds on its Ethernet uplink. A raw
  socket with a BPF filter collects the source MAC addresses (needs
  ``network_mode: host`` and CAP_NET_RAW; not available on Docker Desktop).
* **Active**: the configured networks (settings, else ``HC_SCAN_NETWORKS``,
  else the host's interfaces) are swept for open SSH ports; hosts whose
  MAC address belongs to Aerohive (OUI list or passively seen) are probed with
  the default credentials (admin/aerohive) to read model, serial number and to
  find out whether they are still in factory state.
"""
from __future__ import annotations

import asyncio
import ctypes
import ipaddress
import logging
import os
import re
import socket
import struct
import threading
import time
from dataclasses import dataclass, field

from .parsers import norm_mac, parse_hw_info, parse_running_config, parse_version
from .ssh import HiveAuthError, HiveError, open_session

log = logging.getLogger("hivecontrol.discovery")

AEROHIVE_OUIS = {
    "00:19:77", "08:ea:44", "40:18:b1", "88:5b:dd", "9c:5d:12", "c4:13:e2",
    "c8:67:5e", "d8:54:a2", "e0:1c:41", "f0:9c:e9", "34:85:84",
}

DEFAULT_LINES_OK = ("capwap client", "system led", "no system led", "config rollback",
                    "console ", "admin root-admin", "clock ", "ntp ")


def oui(mac: str | None) -> str | None:
    return mac[:8] if mac else None


def read_arp_table() -> dict[str, str]:
    """ip -> mac from the kernel ARP cache."""
    out: dict[str, str] = {}
    try:
        with open("/proc/net/arp") as fh:
            next(fh)
            for line in fh:
                parts = line.split()
                if len(parts) >= 4 and parts[3] != "00:00:00:00:00:00" and parts[2] != "0x0":
                    out[parts[0]] = parts[3].lower()
    except OSError:
        pass
    return out


def local_networks() -> list[str]:
    """IPv4 networks of the host's physical interfaces (max /22, else /24)."""
    nets: list[str] = []
    try:
        import psutil
        for name, addrs in psutil.net_if_addrs().items():
            if name == "lo" or name.startswith(("docker", "br-", "veth", "virbr", "cni", "flannel", "tailscale", "zt")):
                continue
            for a in addrs:
                if a.family != socket.AF_INET or not a.netmask:
                    continue
                iface = ipaddress.IPv4Interface(f"{a.address}/{a.netmask}")
                if iface.ip.is_loopback or iface.ip.is_link_local:
                    continue
                net = iface.network
                if net.prefixlen < 22:
                    net = ipaddress.IPv4Interface(f"{a.address}/24").network
                if str(net) not in nets:
                    nets.append(str(net))
    except Exception as exc:  # pragma: no cover
        log.warning("cannot list interfaces: %s", exc)
    return nets


def parse_networks(values) -> list[str]:
    """Validate a list (or comma/space separated string) of IPv4 networks; max /20 each."""
    if isinstance(values, str):
        values = re.split(r"[,\s;]+", values)
    out: list[str] = []
    for v in values or []:
        v = (v or "").strip()
        if not v:
            continue
        try:
            net = ipaddress.IPv4Network(v if "/" in v else f"{v}/24", strict=False)
        except ValueError as exc:
            raise ValueError(f"Ungültiges Netz: {v}") from exc
        if net.num_addresses > 4096:
            raise ValueError(f"Netz {v} ist zu groß (max. /20)")
        if str(net) not in out:
            out.append(str(net))
    return out


_DOCKER_NETS = [ipaddress.IPv4Network("172.16.0.0/12"), ipaddress.IPv4Network("192.168.65.0/24")]


def networks_isolated(nets: list[str]) -> bool:
    """True if we run in a container that cannot see the LAN (Docker Desktop on
    Windows/macOS or a bridge network): only Docker-internal networks are visible."""
    if not os.path.exists("/.dockerenv"):
        return False
    try:
        return all(any(ipaddress.IPv4Network(n).subnet_of(d) for d in _DOCKER_NETS) for n in nets)
    except ValueError:
        return False


def own_ips() -> set[str]:
    ips = set()
    try:
        import psutil
        for addrs in psutil.net_if_addrs().values():
            for a in addrs:
                if a.family == socket.AF_INET:
                    ips.add(a.address)
    except Exception:
        pass
    return ips


# ----------------------------------------------------------------- passive
class _SockFilter(ctypes.Structure):
    _fields_ = [("code", ctypes.c_uint16), ("jt", ctypes.c_uint8), ("jf", ctypes.c_uint8), ("k", ctypes.c_uint32)]


class _SockFprog(ctypes.Structure):
    _fields_ = [("len", ctypes.c_uint16), ("filter", ctypes.POINTER(_SockFilter))]


# ldh [12]; jge #0x600 -> drop; ld [14]; jne #0xaaaa0300 -> drop; ldh [18]; jne #0x1977 -> drop; ret 64; drop: ret 0
_BPF = [
    (0x28, 0, 0, 12),
    (0x35, 5, 0, 0x600),
    (0x20, 0, 0, 14),
    (0x15, 0, 3, 0xAAAA0300),
    (0x28, 0, 0, 18),
    (0x15, 0, 1, 0x1977),
    (0x06, 0, 0, 64),
    (0x06, 0, 0, 0),
]


class PassiveListener:
    def __init__(self):
        self.seen: dict[str, float] = {}
        self.available = False
        self.error: str | None = None
        self._thread: threading.Thread | None = None
        self._stop = threading.Event()
        self.on_new = None  # callback(mac) executed in listener thread

    def start(self) -> None:
        try:
            sock = socket.socket(socket.AF_PACKET, socket.SOCK_RAW, socket.htons(0x0003))
            arr = (_SockFilter * len(_BPF))(*[_SockFilter(*ins) for ins in _BPF])
            prog = _SockFprog(len(_BPF), ctypes.cast(arr, ctypes.POINTER(_SockFilter)))
            sock.setsockopt(socket.SOL_SOCKET, 26, bytes(memoryview(prog).cast("B")))  # SO_ATTACH_FILTER
            # drop packets that were queued before the filter was attached
            sock.setblocking(False)
            try:
                while True:
                    sock.recv(65535)
            except BlockingIOError:
                pass
            sock.setblocking(True)
            sock.settimeout(1.0)
        except (PermissionError, OSError, AttributeError) as exc:
            self.error = f"Passive Erkennung nicht verfügbar ({exc}). Container mit network_mode: host starten."
            log.warning(self.error)
            return
        self.available = True
        self._thread = threading.Thread(target=self._run, args=(sock,), daemon=True, name="amrp-listener")
        self._thread.start()

    def _run(self, sock: socket.socket) -> None:
        while not self._stop.is_set():
            try:
                data, addr = sock.recvfrom(128)
            except socket.timeout:
                continue
            except OSError:
                time.sleep(1)
                continue
            if len(data) < 20 or data[14:20] != b"\xaa\xaa\x03\x00\x19\x77":
                continue
            mac = norm_mac(data[6:12].hex())
            if not mac:
                continue
            new = mac not in self.seen
            self.seen[mac] = time.time()
            if new and self.on_new:
                try:
                    self.on_new(mac)
                except Exception:  # pragma: no cover
                    pass

    def stop(self) -> None:
        self._stop.set()


# ----------------------------------------------------------------- active
@dataclass
class Found:
    ip: str
    mac: str | None = None
    serial: str | None = None
    model: str | None = None
    firmware: str | None = None
    hostname: str | None = None
    status: str = "unknown"       # factory | configured | locked | managed | error
    login: dict | None = None      # credentials that worked
    message: str | None = None
    ssh_banner: str | None = None
    passive: bool = False
    first_seen: float = field(default_factory=time.time)
    last_seen: float = field(default_factory=time.time)
    managed_device_id: str | None = None

    def public(self) -> dict:
        return {
            "ip": self.ip, "mac": self.mac, "serial": self.serial, "model": self.model,
            "firmware": self.firmware, "hostname": self.hostname, "status": self.status,
            "default_login": bool(self.login), "message": self.message, "passive": self.passive,
            "first_seen": self.first_seen, "last_seen": self.last_seen,
            "managed_device_id": self.managed_device_id,
            "supported": (self.model or "").upper() == "AP230" if self.model else None,
        }


async def tcp_probe(ip: str, port: int = 22, timeout: float = 0.8) -> str | None:
    try:
        reader, writer = await asyncio.wait_for(asyncio.open_connection(ip, port), timeout)
    except (OSError, asyncio.TimeoutError, TimeoutError):
        return None
    banner = ""
    try:
        line = await asyncio.wait_for(reader.readline(), 1.5)
        banner = line.decode(errors="replace").strip()
    except (asyncio.TimeoutError, TimeoutError, OSError):
        pass
    finally:
        writer.close()
        try:
            await asyncio.wait_for(writer.wait_closed(), 1)
        except Exception:
            pass
    return banner or "open"


async def port_open(ip: str, port: int, timeout: float = 0.8) -> bool:
    try:
        _, writer = await asyncio.wait_for(asyncio.open_connection(ip, port), timeout)
    except (OSError, asyncio.TimeoutError, TimeoutError):
        return False
    writer.close()
    try:
        await asyncio.wait_for(writer.wait_closed(), 1)
    except Exception:
        pass
    return True


async def http_server_header(ip: str, port: int = 80, timeout: float = 2.0) -> str:
    """Value of the ``Server:`` header of a plain HTTP HEAD request ('' if none)."""
    try:
        reader, writer = await asyncio.wait_for(asyncio.open_connection(ip, port), timeout)
    except (OSError, asyncio.TimeoutError, TimeoutError):
        return ""
    try:
        writer.write(f"HEAD / HTTP/1.0\r\nHost: {ip}\r\n\r\n".encode())
        await writer.drain()
        head = await asyncio.wait_for(reader.read(2048), timeout)
    except (OSError, asyncio.TimeoutError, TimeoutError):
        return ""
    finally:
        writer.close()
    for line in head.decode(errors="replace").splitlines():
        if line.lower().startswith("server:"):
            return line.split(":", 1)[1].strip()
    return ""


async def looks_like_hiveos(ip: str) -> bool:
    """Fingerprint for SSH hosts whose MAC address is unknown (Docker Desktop on
    Windows/macOS, or APs in a routed network): HiveOS listens on TCP 3007 and
    5916 and serves its web UI with the Hiawatha web server. Only hosts matching
    this are probed with the default credentials."""
    a, b = await asyncio.gather(port_open(ip, 3007), port_open(ip, 5916))
    if a and b:
        return True
    return "hiawatha" in (await http_server_header(ip)).lower()


def is_factory(running: list[str]) -> bool:
    for line in running:
        if line.startswith(DEFAULT_LINES_OK):
            continue
        return False
    return True


async def probe_device(ip: str, credentials: list[dict]) -> Found:
    f = Found(ip=ip)
    last_exc: Exception | None = None
    for cred in credentials:
        try:
            s = await open_session(ip, cred["username"], cred["password"], timeout=8)
        except HiveAuthError as exc:
            last_exc = exc
            continue
        except HiveError as exc:
            f.status = "error"
            f.message = str(exc)
            return f
        try:
            hw = parse_hw_info(await s.run("show hw-info", timeout=15))
            ver = parse_version(await s.run("show version", timeout=15))
            running = parse_running_config(await s.run("show running-config", timeout=30))
            f.mac = hw.get("mac")
            f.serial = hw.get("serial")
            f.model = hw.get("model") or ver.get("platform")
            f.firmware = ver.get("firmware")
            f.hostname = s.prompt
            f.login = dict(cred)
            f.status = "factory" if is_factory(running) else "configured"
            f.message = None
        except HiveError as exc:
            f.status = "error"
            f.message = str(exc)
        finally:
            await s.close()
        return f
    f.status = "locked"
    f.message = "Anmeldung mit Standard-Zugangsdaten nicht möglich" if last_exc else None
    return f


async def sweep(networks: list[str], exclude: set[str], concurrency: int = 256) -> dict[str, str]:
    """Return ip -> ssh banner for hosts with an open SSH port."""
    ips: list[str] = []
    for n in networks:
        try:
            net = ipaddress.IPv4Network(n, strict=False)
        except ValueError:
            continue
        if net.num_addresses > 4096:
            continue
        ips += [str(h) for h in net.hosts() if str(h) not in exclude]
    sem = asyncio.Semaphore(concurrency)
    found: dict[str, str] = {}

    async def one(ip: str):
        async with sem:
            b = await tcp_probe(ip)
            if b:
                found[ip] = b

    await asyncio.gather(*(one(ip) for ip in dict.fromkeys(ips)))
    return found
