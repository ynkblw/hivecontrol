"""Controller runtime: device sessions, polling, jobs, events, discovery, adoption."""
from __future__ import annotations

import asyncio
import heapq
import os
import logging
import secrets
import time
from collections import deque
from dataclasses import dataclass, field

from . import parsers as P
from .discovery import (AEROHIVE_OUIS, Found, PassiveListener, local_networks, networks_isolated, oui,
                        looks_like_hiveos, own_ips, parse_networks, probe_device, read_arp_table, sweep, tcp_probe)
from .models import Device, Site
from .provision import preview, provision
from .ssh import HiveAuthError, HiveError, HiveSession, open_session
from .store import Store
from .tuning import ChannelTuner

log = logging.getLogger("hivecontrol")


# ----------------------------------------------------------------- jobs/events
@dataclass
class Job:
    id: str
    title: str
    site_id: str | None = None
    status: str = "running"         # running | done | failed
    created: float = field(default_factory=time.time)
    finished: float | None = None
    total: int = 0
    done: int = 0
    log: list[dict] = field(default_factory=list)
    devices: dict[str, dict] = field(default_factory=dict)

    def add(self, level: str, msg: str, device: str | None = None) -> None:
        self.log.append({"ts": time.time(), "level": level, "msg": msg, "device": device})

    def public(self) -> dict:
        return {
            "id": self.id, "title": self.title, "site_id": self.site_id, "status": self.status,
            "created": self.created, "finished": self.finished, "total": self.total, "done": self.done,
            "log": self.log[-200:], "devices": self.devices,
        }


# ----------------------------------------------------------------- device runtime
def expand_ssid(name: str, known: list[str]) -> str:
    """HiveOS shortens long SSIDs in tables ("Guest WiFi Gro..."): map back to the configured name."""
    if not name.endswith("..."):
        return name
    prefix = name[:-3].rstrip()
    hits = [k for k in known if k.startswith(prefix)]
    return hits[0] if len(hits) == 1 else name


class DeviceRuntime:
    SLOW_EVERY = 6

    def __init__(self, ctl: "Controller", device_id: str):
        self.ctl = ctl
        self.device_id = device_id
        self.session: HiveSession | None = None
        self.state = "connecting"   # connecting|online|offline|auth_error|pending
        self.error: str | None = None
        self.status: dict = {}
        self.history: deque = deque(maxlen=360)
        self.poll_count = 0
        self.fail_count = 0
        self.reconnects = 0
        self.connected_since: float | None = None
        self.last_poll: float | None = None
        self.poll_ms: float | None = None
        self.busy: str | None = None
        self.channels: dict[str, list] = {}
        self._wake = asyncio.Event()
        self._stop = False
        self._was_online = False
        self.task = asyncio.create_task(self._loop(), name=f"rt-{device_id}")

    def wake(self) -> None:
        self._wake.set()

    async def _sleep(self, seconds: float) -> None:
        self._wake.clear()
        try:
            await asyncio.wait_for(self._wake.wait(), seconds)
        except (asyncio.TimeoutError, TimeoutError):
            pass

    async def stop(self) -> None:
        self._stop = True
        self.wake()
        self.task.cancel()
        try:
            await self.task
        except (asyncio.CancelledError, Exception):
            pass
        await self._close()

    async def _close(self) -> None:
        if self.session is not None:
            try:
                await self.session.close()
            except Exception:
                pass
        self.session = None

    def _set_state(self, state: str, error: str | None = None) -> None:
        dev = self.ctl.store.device(self.device_id)
        name = dev.name if dev else self.device_id
        if state == "online" and not self._was_online:
            self.ctl.event("info", f"{name} ist online", device=dev)
            self._was_online = True
        elif state in ("offline", "auth_error") and self._was_online:
            self.ctl.event("warn", f"{name} ist nicht mehr erreichbar: {error}", device=dev)
            self._was_online = False
        if state == "auth_error" and self.state != "auth_error":
            self.ctl.event("error", f"{name}: Anmeldung fehlgeschlagen – Passwort prüfen", device=dev)
        self.state = state
        self.error = error

    async def reconnect(self) -> None:
        await self._close()
        self.reconnects += 1
        self.wake()

    async def _loop(self) -> None:
        backoff = 3.0
        while not self._stop:
            dev = self.ctl.store.device(self.device_id)
            if dev is None:
                break
            if not dev.mac or not dev.ip or not dev.password:
                self.state = "pending"
                await self._sleep(15)
                continue
            if self.session is None or not self.session.is_alive():
                await self._close()
                self.state = "connecting" if self.state != "offline" else "offline"
                try:
                    self.session = await open_session(dev.ip, dev.username, dev.password, timeout=10)
                    self.connected_since = time.time()
                    if self.session.host_key_fingerprint and dev.host_key != self.session.host_key_fingerprint:
                        if dev.host_key:
                            self.ctl.event("warn", f"{dev.name}: SSH-Hostschlüssel hat sich geändert", device=dev)
                        dev.host_key = self.session.host_key_fingerprint
                        self.ctl.store.save()
                    self.channels = {}
                    self.poll_count = 0
                    backoff = 3.0
                except HiveAuthError as exc:
                    self._set_state("auth_error", str(exc))
                    await self._sleep(60)
                    continue
                except HiveError as exc:
                    self.fail_count += 1
                    self._set_state("offline", str(exc))
                    if self.fail_count % 3 == 0:
                        self.ctl.relocate(dev)
                    await self._sleep(backoff)
                    backoff = min(backoff * 2, 60)
                    continue
            try:
                t0 = time.monotonic()
                await self.poll(dev)
                self.poll_ms = (time.monotonic() - t0) * 1000
                self.last_poll = time.time()
                self.fail_count = 0
                self._set_state("online")
            except HiveError as exc:
                self.fail_count += 1
                self._set_state("offline", str(exc))
                await self._close()
                self.reconnects += 1
                await self._sleep(2)
                continue
            except Exception as exc:  # parser bug etc. - keep the session
                log.exception("poll failed for %s", dev.name)
                self.error = f"Interner Fehler beim Abfragen: {exc}"
            await self._sleep(max(3, self.ctl.store.state.settings.poll_interval))

    async def poll(self, dev: Device) -> None:
        s = self.session
        assert s is not None
        st = dict(self.status)
        slow = self.poll_count % self.SLOW_EVERY == 0
        self.poll_count += 1

        st["interfaces"] = P.parse_interfaces(await s.run("show interface"))
        radios = {}
        for r in ("wifi0", "wifi1"):
            radios[r] = P.parse_wifi_detail(await s.run(f"show interface {r}"))
        clients = P.parse_stations(await s.run("show station"))
        amrp = P.parse_amrp(await s.run("show amrp"))
        amrp_nb = P.parse_amrp_neighbors(await s.run("show amrp neighbor"))
        hive_nb = P.parse_hive_neighbors(await s.run(f"show hive {amrp['hive']} neighbor")) if amrp.get("hive") else []

        dev = self.ctl.store.device(self.device_id)
        site = self.ctl.store.site(dev.site_id) if dev else None
        known = [w.ssid for w in site.wifi] if site else []
        for r in ("wifi0", "wifi1"):
            radios[r]["clients"] = sum(1 for c in clients if (c.get("ifname") or "").startswith(r))
            # the radio's own interface row tells us the SSIDs on it (HiveOS truncates long names)
            radios[r]["ssids"] = sorted({expand_ssid(i["ssid"], known) for i in st["interfaces"]
                                         if i["name"].startswith(r + ".") and i.get("ssid")})
        for c in clients:
            if c.get("ssid"):
                c["ssid"] = expand_ssid(c["ssid"], known)
        st["radios"] = radios
        st["clients"] = clients
        if amrp.get("uplink_wireless") and amrp_nb and not any(n.get("wireless") for n in amrp_nb):
            amrp["uplink_wireless"] = False      # portal reached over a cable (e.g. via another AP's eth1)
        st["mesh"] = {**amrp, "neighbors": amrp_nb, "hive_neighbors": hive_nb}
        uplink = "lan" if amrp.get("is_portal") else ("mesh" if amrp.get("uplink_wireless") else None)
        prev = self.status.get("_uplink")
        st["_uplink"] = uplink or prev
        if uplink and prev and uplink != prev and dev:
            if uplink == "mesh":
                via = getattr(self.ctl._owner(amrp.get("portal_mac"), self.ctl.store.state.devices), "name", None)
                self.ctl.event("warn", f"{dev.name}: Uplink jetzt über WLAN-Mesh{' via ' + via if via else ''} "
                                       f"(kein LAN-Link an eth0?)", device=dev)
            else:
                self.ctl.event("info", f"{dev.name}: Uplink wieder über LAN", device=dev)

        if slow:
            ver = P.parse_version(await s.run("show version"))
            st["uptime"] = ver.get("uptime")
            st["firmware"] = ver.get("firmware")
            st["cpu"] = P.parse_cpu(await s.run("show cpu"))
            st["memory"] = P.parse_memory(await s.run("show memory"))
            st["temperature"] = P.parse_temperature(await s.run("show system temperature"))
            st["led"] = P.parse_led(await s.run("show system led"))
            st["mgt0"] = P.parse_mgt0(await s.run("show interface mgt0"))
            st["ports"] = {e: P.parse_eth_detail(await s.run(f"show interface {e}")) for e in ("eth0", "eth1")}
            if ver.get("firmware") and dev.firmware != ver.get("firmware"):
                dev.firmware = ver.get("firmware")
                self.ctl.store.save()
        elif st.get("uptime") is not None and self.last_poll:
            st["uptime"] = st["uptime"] + int(time.time() - self.last_poll)
        for r in ("wifi0", "wifi1"):
            if not self.channels.get(r):        # empty while the radio restarts: ask again next time
                try:
                    self.channels[r] = P.parse_channel_list(await s.run(f"show interface {r} channel"))
                except HiveError:
                    self.channels[r] = []
        st["polled_at"] = time.time()
        self.status = st
        self.history.append({
            "ts": round(time.time()),
            "clients": len(clients),
            "cpu": st.get("cpu"),
            "util0": radios["wifi0"].get("util_total"),
            "util1": radios["wifi1"].get("util_total"),
        })


# ----------------------------------------------------------------- controller
class Controller:
    def __init__(self, data_dir: str):
        self.store = Store(data_dir)
        self.events: deque = deque(maxlen=500)
        self.jobs: dict[str, Job] = {}
        self.runtimes: dict[str, DeviceRuntime] = {}
        self.discovered: dict[str, Found] = {}
        self.passive = PassiveListener()
        self.scan_state: dict = {"running": False, "last": None, "networks": [], "error": None, "duration": None}
        self._scan_lock = asyncio.Lock()
        self._device_locks: dict[str, asyncio.Lock] = {}
        self._pending_apply: dict[str, set] = {}
        self._apply_timers: dict[str, asyncio.TimerHandle] = {}
        self._tasks: list[asyncio.Task] = []
        self._loop: asyncio.AbstractEventLoop | None = None
        self._probe_queue: set[str] = set()
        self.tuner = ChannelTuner(self)

    # ------------------------------------------------------------- lifecycle
    async def start(self) -> None:
        self._loop = asyncio.get_running_loop()
        self.passive.on_new = self._passive_new
        self.passive.start()
        for d in self.store.state.devices:
            if d.mac:
                self.ensure_runtime(d.id)
        self._tasks.append(asyncio.create_task(self._discovery_loop()))
        for s in self.store.state.sites:        # the controller was restarted during the setup
            self.tuner.schedule(s.id)
        self.event("info", "Controller gestartet")

    async def stop(self) -> None:
        self.passive.stop()
        for t in self._tasks:
            t.cancel()
        await self.tuner.stop()
        await asyncio.gather(*(rt.stop() for rt in list(self.runtimes.values())), return_exceptions=True)

    # ------------------------------------------------------------- events
    def event(self, level: str, msg: str, device: Device | None = None, site_id: str | None = None) -> None:
        self.events.append({
            "ts": time.time(), "level": level, "msg": msg,
            "device_id": device.id if device else None,
            "site_id": device.site_id if device else site_id,
        })
        getattr(log, {"error": "error", "warn": "warning"}.get(level, "info"))(msg)

    # ------------------------------------------------------------- runtimes
    def ensure_runtime(self, device_id: str) -> DeviceRuntime:
        rt = self.runtimes.get(device_id)
        if rt is None:
            rt = DeviceRuntime(self, device_id)
            self.runtimes[device_id] = rt
        return rt

    async def remove_runtime(self, device_id: str) -> None:
        rt = self.runtimes.pop(device_id, None)
        if rt:
            await rt.stop()

    def device_lock(self, device_id: str) -> asyncio.Lock:
        return self._device_locks.setdefault(device_id, asyncio.Lock())

    def relocate(self, dev: Device) -> None:
        """Device unreachable: look for its MAC under a different IP."""
        arp = read_arp_table()
        for ip, mac in arp.items():
            if mac == dev.mac and ip != dev.ip:
                self.event("info", f"{dev.name}: neue IP-Adresse {ip} (vorher {dev.ip})", device=dev)
                dev.ip = ip
                self.store.save()
                return
        # trigger a scan to refresh the ARP cache
        if not self.scan_state["running"]:
            asyncio.get_event_loop().create_task(self.scan(reason="relocate"))

    # ------------------------------------------------------------- discovery
    def _passive_new(self, mac: str) -> None:
        if self._loop is None:
            return
        self._loop.call_soon_threadsafe(self._on_passive_mac, mac)

    def _on_passive_mac(self, mac: str) -> None:
        if self.store.device_by_mac(mac):
            return
        arp = {m: ip for ip, m in read_arp_table().items()}
        ip = arp.get(mac)
        if ip and ip not in self._probe_queue:
            self._probe_queue.add(ip)
            asyncio.get_event_loop().create_task(self._probe_ip(ip, passive=True))
        elif not ip and not self.scan_state["running"]:
            asyncio.get_event_loop().create_task(self.scan(reason="passive"))

    def _credentials_for(self, mac: str | None) -> list[dict]:
        creds = []
        dev = self.store.device_by_mac(mac) if mac else None
        if dev and dev.password:
            creds.append({"username": dev.username, "password": dev.password})
        for c in self.store.state.settings.default_credentials:
            item = {"username": c.username, "password": c.password}
            if item not in creds:
                creds.append(item)
        return creds

    async def _probe_ip(self, ip: str, passive: bool = False, mac_hint: str | None = None) -> Found | None:
        try:
            # a known device at this IP -> just update bookkeeping
            known = next((d for d in self.store.state.devices if d.ip == ip and d.mac), None)
            if known and (mac_hint is None or mac_hint == known.mac):
                return None
            found = await probe_device(ip, self._credentials_for(mac_hint))
            found.passive = passive or (mac_hint in self.passive.seen if mac_hint else False)
            if not found.mac:
                found.mac = mac_hint
            dev = self.store.device_by_mac(found.mac)
            if dev:
                found.status = "managed"
                found.managed_device_id = dev.id
                if dev.ip != ip:
                    self.event("info", f"{dev.name}: IP-Adresse geändert {dev.ip} → {ip}", device=dev)
                    dev.ip = ip
                    self.store.save()
                    if dev.id in self.runtimes:
                        await self.runtimes[dev.id].reconnect()
            key = found.mac or ip
            old = self.discovered.get(key)
            # drop stale entries with same ip but different key (e.g. first seen without MAC)
            for k, v in list(self.discovered.items()):
                if v.ip == ip and k != key:
                    old = old or v
                    del self.discovered[k]
            if old:
                found.first_seen = old.first_seen
            self.discovered[key] = found
            labels = {"factory": "Werkseinstellungen", "configured": "bereits konfiguriert", "locked": "Passwort unbekannt"}
            if found.status in labels and (not old or old.status != found.status):
                self.event("info", f"{'Neues Gerät gefunden' if not old else 'Gerätestatus geändert'}: "
                                   f"{found.model or 'Aerohive AP'} {found.ip} ({labels[found.status]})")
            return found
        finally:
            self._probe_queue.discard(ip)

    def scan_networks(self) -> list[str]:
        nets = [n for n in self.store.state.settings.scan_networks if n.strip()]
        if nets:
            return nets
        try:
            env = parse_networks(os.environ.get("HC_SCAN_NETWORKS", ""))
        except ValueError as exc:
            log.warning("HC_SCAN_NETWORKS ignoriert: %s", exc)
            env = []
        return env or local_networks()

    def networks_isolated(self) -> bool:
        """No LAN visible and nothing configured (typical for Docker Desktop)."""
        return networks_isolated(self.scan_networks())

    async def scan(self, reason: str = "manual") -> dict:
        if self._scan_lock.locked():
            return self.scan_state
        async with self._scan_lock:
            t0 = time.time()
            self.scan_state.update(running=True, error=None)
            try:
                nets = self.scan_networks()
                self.scan_state["networks"] = nets
                hosts = await sweep(nets, own_ips())
                arp = read_arp_table()
                passive = self.passive.seen
                candidates = []
                unknown = []
                for ip, banner in hosts.items():
                    mac = arp.get(ip)
                    if mac and (oui(mac) in AEROHIVE_OUIS or mac in passive or self.store.device_by_mac(mac)):
                        candidates.append((ip, mac))
                    elif not mac:
                        unknown.append(ip)
                # no MAC address (Docker Desktop / routed network): fingerprint instead
                if unknown:
                    flags = await asyncio.gather(*(looks_like_hiveos(ip) for ip in unknown))
                    candidates += [(ip, None) for ip, ok in zip(unknown, flags) if ok]
                sem = asyncio.Semaphore(12)

                async def probe(ip, mac):
                    async with sem:
                        await self._probe_ip(ip, passive=mac in passive, mac_hint=mac)

                await asyncio.gather(*(probe(ip, mac) for ip, mac in candidates), return_exceptions=True)
                # forget devices not seen for 30 minutes
                cutoff = time.time() - 1800
                seen_ips = {ip for ip, _ in candidates}
                for k, f in list(self.discovered.items()):
                    if f.ip in seen_ips:
                        f.last_seen = time.time()
                    elif f.last_seen < cutoff:
                        del self.discovered[k]
                self.scan_state["found_hosts"] = len(hosts)
                self.scan_state["candidates"] = len(candidates)
            except Exception as exc:  # noqa: BLE001
                log.exception("scan failed")
                self.scan_state["error"] = str(exc)
            finally:
                self.scan_state.update(running=False, last=time.time(), duration=round(time.time() - t0, 1),
                                       reason=reason)
            return self.scan_state

    async def _discovery_loop(self) -> None:
        await asyncio.sleep(2)
        while True:
            try:
                await self.scan(reason="auto")
            except Exception:  # pragma: no cover
                log.exception("discovery loop")
            await asyncio.sleep(max(60, self.store.state.settings.scan_interval))

    def discovery_list(self) -> list[dict]:
        out = []
        for f in self.discovered.values():
            if f.status == "managed" or (f.mac and self.store.device_by_mac(f.mac)):
                continue
            d = f.public()
            d["passive_seen"] = bool(f.mac and f.mac in self.passive.seen)
            out.append(d)
        out.sort(key=lambda x: (x["status"] != "factory", x["ip"]))
        return out

    async def probe_manual(self, ip: str, username: str, password: str) -> Found:
        f = await probe_device(ip, [{"username": username, "password": password}])
        if f.status in ("factory", "configured"):
            key = f.mac or ip
            self.discovered[key] = f
        return f

    # ------------------------------------------------------------- adoption
    async def adopt(self, ip: str, site_id: str, name: str | None = None, username: str | None = None,
                    password: str | None = None, slot_id: str | None = None) -> tuple[Device, Job]:
        site = self.store.site(site_id)
        if site is None:
            raise ValueError("System nicht gefunden")
        found = next((f for f in self.discovered.values() if f.ip == ip), None)
        creds = []
        if username and password:
            creds.append({"username": username, "password": password})
        if found and found.login:
            creds.append(found.login)
        creds += self._credentials_for(found.mac if found else None)
        session = None
        used = None
        for c in creds:
            try:
                session = await open_session(ip, c["username"], c["password"], timeout=10)
                used = c
                break
            except HiveAuthError:
                continue
        if session is None or used is None:
            raise HiveAuthError("Anmeldung am Gerät fehlgeschlagen – bitte Zugangsdaten angeben")
        try:
            hw = P.parse_hw_info(await session.run("show hw-info"))
            ver = P.parse_version(await session.run("show version"))
            host_key = session.host_key_fingerprint
        finally:
            await session.close()
        mac = hw.get("mac")
        if not mac:
            raise HiveError("MAC-Adresse des Geräts konnte nicht gelesen werden")
        existing = self.store.device_by_mac(mac)
        if existing and existing.id != slot_id:
            raise ValueError(f"Dieses Gerät wird bereits als '{existing.name}' verwaltet")
        if slot_id:
            dev = self.store.device(slot_id)
            if dev is None:
                raise ValueError("Geräteplatz nicht gefunden")
            if dev.mac and dev.id in self.runtimes:
                await self.remove_runtime(dev.id)
        else:
            dev = Device(site_id=site_id, name=name or f"AP230-{mac.replace(':', '')[-6:].upper()}")
            self.store.state.devices.append(dev)
        if name:
            dev.name = name
        dev.site_id = site_id
        dev.mac = mac
        dev.serial = hw.get("serial")
        dev.model = hw.get("model") or ver.get("platform")
        dev.firmware = ver.get("firmware")
        dev.ip = ip
        dev.username = used["username"]
        dev.password = used["password"]
        dev.host_key = host_key
        dev.adopted_at = time.time()
        dev.applied_secrets = {}
        dev.invisible = []
        dev.config_dirty = True
        self.store.save()
        if found:
            self.discovered.pop(found.mac or found.ip, None)
        self.event("info", f"{dev.name} ({dev.model}, {ip}) übernommen in System '{site.name}'", device=dev)
        self.ensure_runtime(dev.id)
        job = self.start_apply(site_id, [dev.id], title=f"{dev.name} wird eingerichtet")
        self.tuner.schedule(site_id)
        return dev, job

    async def assign_hardware(self, slot_id: str, source_device_id: str) -> tuple[Device, Job]:
        """Move the hardware of an adopted device onto a (placeholder) device config."""
        slot = self.store.device(slot_id)
        src = self.store.device(source_device_id)
        if not slot or not src:
            raise ValueError("Gerät nicht gefunden")
        if slot.id == src.id:
            raise ValueError("Quelle und Ziel sind identisch")
        await self.remove_runtime(src.id)
        if slot.mac:
            await self.remove_runtime(slot.id)
        for attr in ("mac", "serial", "model", "firmware", "ip", "username", "password", "host_key",
                     "applied_secrets", "invisible", "adopted_at"):
            setattr(slot, attr, getattr(src, attr))
        slot.config_dirty = True
        self.store.state.devices = [d for d in self.store.state.devices if d.id != src.id]
        self.store.save()
        self.event("info", f"Hardware {slot.mac} übernimmt Konfiguration '{slot.name}'", device=slot)
        self.ensure_runtime(slot.id)
        job = self.start_apply(slot.site_id, [slot.id], title=f"{slot.name} wird konfiguriert")
        self.tuner.schedule(slot.site_id)
        return slot, job

    async def _restart_device(self, dev: Device, command: str) -> None:
        """Run 'reset config' / 'reboot', answer HiveOS' (Y/N) question (needs Enter) and
        verify that the AP really goes down – never assume success."""
        s = await open_session(dev.ip, dev.username, dev.password or "", timeout=10)
        try:
            await s.run(command, timeout=12, confirm=b"y\r")
        except HiveError:
            pass                      # the AP usually drops the session while restarting
        finally:
            try:
                await s.close()
            except Exception:  # noqa: BLE001
                pass
        down = 0
        deadline = time.monotonic() + 60
        while time.monotonic() < deadline:
            if await tcp_probe(dev.ip, timeout=1.0) is None:
                down += 1
                if down >= 2:
                    return
            else:
                down = 0
            await asyncio.sleep(1.5)
        raise HiveError(f"{dev.name} hat '{command}' nicht ausgeführt (SSH weiterhin erreichbar)")

    async def _rediscover(self, ip: str, mac: str | None) -> None:
        """After a factory reset: probe the AP as soon as it is back so it shows up as new."""
        for _ in range(30):                      # up to ~10 minutes
            await asyncio.sleep(20)
            if await tcp_probe(ip, timeout=1.0) is None:
                continue
            found = await self._probe_ip(ip, mac_hint=mac)
            if found and found.status in ("factory", "managed"):
                return

    async def forget(self, device_id: str, factory_reset: bool = False) -> None:
        dev = self.store.device(device_id)
        if not dev:
            raise ValueError("Gerät nicht gefunden")
        if factory_reset:
            if not (dev.ip and dev.password):
                raise ValueError("Zurücksetzen nicht möglich: keine Zugangsdaten bekannt")
            await self._restart_device(dev, "reset config")    # raises -> device stays managed
            self.event("info", f"{dev.name} wird auf Werkseinstellungen zurückgesetzt und neu gestartet", device=dev)
            asyncio.get_event_loop().create_task(self._rediscover(dev.ip, dev.mac))
        await self.remove_runtime(device_id)
        self.store.state.devices = [d for d in self.store.state.devices if d.id != device_id]
        self.store.save()
        self.event("info", f"{dev.name} wurde aus dem Controller entfernt", site_id=dev.site_id)

    async def reboot(self, device_id: str) -> None:
        dev = self.store.device(device_id)
        if not dev or not dev.ip:
            raise ValueError("Gerät nicht gefunden")
        await self._restart_device(dev, "reboot")
        self.event("info", f"{dev.name} wird neu gestartet", device=dev)
        rt = self.runtimes.get(device_id)
        if rt:
            await rt.reconnect()

    async def run_command(self, device_id: str, command: str) -> str:
        rt = self.runtimes.get(device_id)
        if not rt or not rt.session:
            raise HiveError("Keine SSH-Verbindung zum Gerät")
        return await rt.session.run(command, timeout=60)

    # ------------------------------------------------------------- provisioning
    def mark_dirty(self, site_id: str, device_ids: list[str] | None = None, reason: str = "") -> None:
        devs = [d for d in self.store.site_devices(site_id) if device_ids is None or d.id in device_ids]
        for d in devs:
            d.config_dirty = True
        self.store.save()
        if self.store.state.settings.auto_apply:
            self.schedule_apply(site_id, [d.id for d in devs if d.mac])

    def schedule_apply(self, site_id: str, device_ids: list[str], delay: float = 1.5) -> None:
        if not device_ids:
            return
        self._pending_apply.setdefault(site_id, set()).update(device_ids)
        t = self._apply_timers.pop(site_id, None)
        if t:
            t.cancel()
        loop = asyncio.get_event_loop()

        def fire():
            ids = list(self._pending_apply.pop(site_id, set()))
            self._apply_timers.pop(site_id, None)
            if ids:
                self.start_apply(site_id, ids, title="Änderungen werden angewendet")

        self._apply_timers[site_id] = loop.call_later(delay, fire)

    def start_apply(self, site_id: str, device_ids: list[str] | None = None, title: str | None = None) -> Job:
        job = Job(id=secrets.token_hex(4), title=title or "Konfiguration anwenden", site_id=site_id)
        self.jobs[job.id] = job
        if len(self.jobs) > 50:
            for k in sorted(self.jobs, key=lambda k: self.jobs[k].created)[:-50]:
                del self.jobs[k]
        asyncio.get_event_loop().create_task(self._run_apply(job, site_id, device_ids))
        return job

    async def _run_apply(self, job: Job, site_id: str, device_ids: list[str] | None) -> None:
        site = self.store.site(site_id)
        if site is None:
            job.status = "failed"
            job.add("error", "System nicht gefunden")
            return
        devs = [d for d in self.store.site_devices(site_id)
                if d.mac and d.ip and (device_ids is None or d.id in device_ids)]
        job.total = len(devs)
        if not devs:
            job.add("info", "Keine verwalteten Geräte in diesem System")
            job.status = "done"
            job.finished = time.time()
            return

        def wireless(d: Device) -> bool:
            rt = self.runtimes.get(d.id)
            return bool(rt and rt.status.get("mesh", {}).get("uplink_wireless"))

        waves = [[d for d in devs if wireless(d)], [d for d in devs if not wireless(d)]]
        sem = asyncio.Semaphore(6)
        failed = False

        async def one(dev: Device):
            nonlocal failed
            async with sem, self.device_lock(dev.id):
                rt = self.runtimes.get(dev.id)
                if rt:
                    rt.busy = "Konfiguration wird angewendet"
                job.devices[dev.id] = {"name": dev.name, "status": "running"}

                async def emit(level, msg):
                    job.add(level, msg, dev.name)

                try:
                    info = await provision(site, dev, self.store.state.settings, emit=emit)
                    ok = bool(info.ok)
                    job.devices[dev.id] = {"name": dev.name, "status": "ok" if ok else "warn", "message": info.message}
                    self.event("info" if ok else "warn", f"{dev.name}: {info.message}", device=dev)
                    if not ok:
                        failed = True
                except Exception as exc:  # noqa: BLE001
                    failed = True
                    msg = str(exc) or exc.__class__.__name__
                    job.add("error", msg, dev.name)
                    job.devices[dev.id] = {"name": dev.name, "status": "error", "message": msg}
                    dev.last_apply.ok = False
                    dev.last_apply.at = time.time()
                    dev.last_apply.message = msg
                    self.event("error", f"{dev.name}: Konfiguration fehlgeschlagen – {msg}", device=dev)
                finally:
                    self.store.save()
                    job.done += 1
                    if rt:
                        rt.busy = None
                        rt.wake()

        for wave in waves:
            if wave:
                await asyncio.gather(*(one(d) for d in wave))
        job.status = "failed" if failed else "done"
        job.finished = time.time()

    async def preview(self, device_id: str) -> dict:
        dev = self.store.device(device_id)
        if not dev:
            raise ValueError("Gerät nicht gefunden")
        site = self.store.site(dev.site_id)
        rt = self.runtimes.get(device_id)
        if not rt or not rt.session:
            raise HiveError("Keine SSH-Verbindung zum Gerät")
        return await preview(rt.session, site, dev)

    # ------------------------------------------------------------- views
    def device_public(self, d: Device, detail: bool = False) -> dict:
        rt = self.runtimes.get(d.id)
        st = rt.status if rt else {}
        radios = st.get("radios", {})
        mesh = st.get("mesh", {})
        data = {
            "id": d.id, "site_id": d.site_id, "name": d.name, "mac": d.mac, "serial": d.serial,
            "model": d.model, "firmware": d.firmware, "ip": d.ip, "hostname": d.hostname,
            "state": "unassigned" if not d.mac else (rt.state if rt else "connecting"),
            "busy": rt.busy if rt else None,
            "error": rt.error if rt else None,
            "uptime": st.get("uptime"),
            "clients": len(self._status(d).get("clients", [])),
            "cpu": st.get("cpu"),
            "memory": (st.get("memory") or {}).get("used_pct"),
            "temperature": st.get("temperature"),
            "radios": {k: {kk: v.get(kk) for kk in ("channel", "width", "tx_power", "eirp", "util_total",
                                                     "noise_floor", "clients", "mode", "oper_up", "ssids")}
                       for k, v in radios.items()},
            "mesh": {"is_portal": mesh.get("is_portal"), "uplink_wireless": mesh.get("uplink_wireless"),
                     "hive": mesh.get("hive"), "portal_mac": mesh.get("portal_mac")},
            "led": (st.get("led") or {}).get("brightness"),
            "config_dirty": d.config_dirty,
            "last_apply": d.last_apply.model_dump(),
            "adopted_at": d.adopted_at,
            "overrides": d.overrides.model_dump(),
            "polled_at": st.get("polled_at"),
        }
        if detail:
            data["status"] = st
            data["history"] = list(rt.history) if rt else []
            data["channels"] = rt.channels if rt else {}
            data["host_key"] = d.host_key
            data["username"] = d.username
            site = self.store.site(d.site_id)
            data["password_synced"] = bool(site and (d.overrides.device_password or site.device_password) == d.password)
        return data

    def clients(self, site_id: str | None) -> list[dict]:
        out = []
        site = self.store.site(site_id) if site_id else None
        vlan_by_ssid = {w.ssid: w.vlan for w in site.wifi} if site else {}
        for d in self.store.state.devices:
            if site_id and d.site_id != site_id:
                continue
            for c in self._status(d).get("clients", []):
                out.append({**c, "ap_id": d.id, "ap_name": d.name, "network_vlan": vlan_by_ssid.get(c.get("ssid"))})
        out.sort(key=lambda c: (c.get("ap_name") or "", c.get("rssi") or -100), reverse=False)
        return out

    # ------------------------------------------------------------- mesh paths
    def _status(self, d: Device) -> dict:
        """Live values of an AP; an unreachable one has none (its last values would be stale)."""
        rt = self.runtimes.get(d.id)
        return rt.status if rt and rt.state not in ("offline", "auth_error") else {}

    def _role(self, d: Device) -> str:
        mesh = self._status(d).get("mesh", {})
        return "portal" if mesh.get("is_portal") else ("mesh" if mesh.get("uplink_wireless") else "unknown")

    @staticmethod
    def _owner(mac: str | None, devs: list[Device]) -> Device | None:
        """The AP a radio MAC belongs to (every AP owns a block of 64 addresses from its base MAC on)."""
        if not mac:
            return None
        num = int(mac.replace(":", ""), 16)
        near = [(num - int(d.mac.replace(":", ""), 16), d) for d in devs if d.mac]
        block = [x for x in near if 0 <= x[0] < 64]
        if block:
            return min(block, key=lambda x: x[0])[1]
        return next((d for d in devs if d.mac and d.mac[:14] == mac[:14]), None)

    def mesh_paths(self, site_id: str) -> dict[str, list[dict]]:
        """Way of every mesh point to its portal: {device id: [{"to": id, "links": [...]}, ...]}.

        HiveOS names only the portal, not the APs in between. They are derived from the measured
        radio links: like AMRP we take the way with the least airtime (rate of every hop).
        """
        devs = [d for d in self.store.site_devices(site_id) if d.mac]
        links: dict[tuple[str, str], list[dict]] = {}
        for d in devs:
            for nb in self._status(d).get("mesh", {}).get("hive_neighbors", []):
                other = self._owner(nb.get("mac"), devs)
                if other and other.id != d.id:
                    links.setdefault((d.id, other.id), []).append(nb)
        for (a, b), found in list(links.items()):           # seen from one side only
            links.setdefault((b, a), found)

        def cost(found: list[dict]) -> float:
            return 1 + min(1000 / max(nb.get("tx_rate") or 1, 1) for nb in found)

        role = {d.id: self._role(d) for d in devs}
        trees: dict[str, dict[str, tuple[float, str | None]]] = {}
        for portal in (i for i, r in role.items() if r == "portal"):
            best: dict[str, tuple[float, str | None]] = {portal: (0.0, None)}
            heap = [(0.0, portal)]
            while heap:
                dist, node = heapq.heappop(heap)
                if dist > best[node][0]:
                    continue
                for (child, parent), found in links.items():
                    if parent != node or role.get(child) != "mesh":
                        continue
                    new = dist + cost(found)
                    if new < best.get(child, (float("inf"), None))[0]:
                        best[child] = (new, node)
                        heapq.heappush(heap, (new, child))
            trees[portal] = best

        out: dict[str, list[dict]] = {}
        for d in devs:
            if role[d.id] != "mesh":
                continue
            owner = self._owner(self._status(d)["mesh"].get("portal_mac"), devs)
            portal = owner.id if owner else None
            if portal not in trees or d.id not in trees[portal]:
                reach = [p for p, t in trees.items() if d.id in t]
                portal = min(reach, key=lambda p: trees[p][d.id][0]) if reach else None
            if portal is None:
                continue
            hops, node = [], d.id
            while node != portal:
                parent = trees[portal][node][1]
                found = sorted(links[(node, parent)], key=lambda nb: nb.get("band") or "", reverse=True)
                hops.append({"to": parent, "links": [{k: nb.get(k) for k in ("band", "channel", "rssi", "tx_rate")}
                                                     for nb in found]})
                node = parent
            out[d.id] = hops
        return out

    def find_client(self, ip: str | None, mac: str | None = None) -> tuple[Device, dict] | None:
        """The Wi-Fi client with this address and the AP it is connected to."""
        mac = mac or read_arp_table().get(ip or "")
        hits = []
        for d in self.store.state.devices:
            for c in self._status(d).get("clients", []):
                if (mac and c["mac"] == mac) or (not mac and ip and c.get("ip") == ip):
                    hits.append((d, c))
        # after roaming the old AP can list the client a little longer: the newest association wins
        return min(hits, key=lambda h: h[1].get("assoc_time") or "~") if hits else None

    def client_path(self, ip: str | None, mac: str | None = None) -> dict:
        """All APs between a Wi-Fi client and the LAN. ``mac`` is the user's choice if the address is no help."""
        hit, manual = self.find_client(ip), False
        if hit is None and mac:
            hit, manual = self.find_client(None, mac), True
        if hit is None:
            return {"client": None, "hops": [], "manual": False}
        ap, client = hit
        hops = [{"id": ap.id, "name": ap.name, "role": self._role(ap), "links": []}]
        for h in self.mesh_paths(ap.site_id).get(ap.id, []):
            d = self.store.device(h["to"])
            hops.append({"id": d.id, "name": d.name, "role": self._role(d), "links": h["links"]})
        return {"client": client, "hops": hops, "manual": manual}

    def poll_soon(self, max_age: float) -> None:
        """Ask the APs for fresh values if the last ones are older than ``max_age`` seconds."""
        for rt in self.runtimes.values():
            if rt.session and not rt.busy and rt.last_poll and time.time() - rt.last_poll > max_age:
                rt.wake()

    def topology(self, site_id: str) -> dict:
        devs = self.store.site_devices(site_id)
        paths = self.mesh_paths(site_id)
        by_mac: dict[str, Device] = {}
        nodes = []
        links = []
        for d in devs:
            if not d.mac:
                continue
            by_mac[d.mac] = d
        for d in devs:
            if not d.mac:
                continue
            rt = self.runtimes.get(d.id)
            st = self._status(d)
            mesh = st.get("mesh", {})
            radios = st.get("radios", {})
            nodes.append({
                "id": d.id, "name": d.name, "mac": d.mac, "ip": d.ip,
                "state": rt.state if rt else "connecting",
                "role": self._role(d),
                "clients": len(st.get("clients", [])),
                "channel24": radios.get("wifi0", {}).get("channel"),
                "channel5": radios.get("wifi1", {}).get("channel"),
                "hive": mesh.get("hive"),
                "wifi1_mode": radios.get("wifi1", {}).get("mode"),
                "portal_id": getattr(self._owner(mesh.get("portal_mac"), devs), "id", None),
                "uplink": (paths.get(d.id) or [None])[0],
            })
            for nb in mesh.get("hive_neighbors", []):
                other = self._owner(nb["mac"], devs)
                links.append({"from": d.id, "to": other.id if other else None, "to_mac": nb["mac"],
                              "type": "wireless", "rssi": nb.get("rssi"), "snr": nb.get("snr"),
                              "tx_rate": nb.get("tx_rate"), "rx_rate": nb.get("rx_rate"),
                              "band": nb.get("band"), "channel": nb.get("channel"), "state": nb.get("state"),
                              "conn_time": nb.get("conn_time")})
            for nb in mesh.get("neighbors", []):
                if nb.get("wireless"):
                    continue
                other = by_mac.get(nb["mac"])
                links.append({"from": d.id, "to": other.id if other else None, "to_mac": nb["mac"],
                              "type": "wired", "ip": nb.get("ip"), "ifname": nb.get("ifname")})
        return {"nodes": nodes, "links": links}

    def health(self) -> list[dict]:
        out = []
        for d in self.store.state.devices:
            if not d.mac:
                continue
            rt = self.runtimes.get(d.id)
            s = rt.session if rt else None
            stats = s.stats if s else None
            out.append({
                "id": d.id, "name": d.name, "ip": d.ip, "site_id": d.site_id,
                "state": rt.state if rt else "stopped",
                "error": rt.error if rt else None,
                "connected_since": rt.connected_since if rt and s else None,
                "last_poll": rt.last_poll if rt else None,
                "poll_ms": round(rt.poll_ms) if rt and rt.poll_ms else None,
                "latency_ms": round(stats.last_latency_ms, 1) if stats and stats.last_latency_ms else None,
                "avg_latency_ms": round(stats.avg_latency_ms, 1) if stats and stats.avg_latency_ms else None,
                "latencies": [round(x, 1) for x in stats.latencies] if stats else [],
                "commands": stats.commands if stats else 0,
                "errors": stats.errors if stats else 0,
                "reconnects": rt.reconnects if rt else 0,
                "host_key": d.host_key,
                "server_version": s.server_version if s else None,
                "username": d.username,
            })
        return out
