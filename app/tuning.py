"""Common channels for all APs of a site.

A mesh link only works if both ends use the same channel, but with automatic selection every AP
picks its own. So right after the setup, while all APs still hang on the LAN, they measure the
candidate channels together and the quietest one is set for the whole site. Only then the cables
may go: an AP that loses its cable finds its neighbours on the channel it already uses.

The measurement steps all radios through the candidates and reads the channel utilisation. These
channels only live in the running configuration of the APs; the result is applied and saved like
any other setting, with the usual rollback protection.
"""
from __future__ import annotations

import asyncio
import logging
import time
from typing import TYPE_CHECKING

from . import parsers as P
from .models import ChannelTuning, Device, Site
from .ssh import HiveError, HiveSession, open_session

if TYPE_CHECKING:
    from .controller import Controller

log = logging.getLogger("hivecontrol.tuning")

SETUP_PERIOD = 2 * 3600.0   # later on a site is in operation and is never re-tuned by itself
QUIET = 45.0                # more APs are usually adopted right after the first one
PATIENCE = 300.0            # how long all APs may take to be online after that
POLL = 3.0
STEP_LIMIT = 75.0           # per channel; a radio may restart for quite a while after the change
SAMPLE_GAP = 3.0
SETTLE = 3                  # readings in a row until the utilisation is meaningful ...
SAMPLES = 3                 # ... and those that count
MAX_CANDIDATES = 4

RADIOS = {"wifi0": "band24", "wifi1": "band5"}
LABELS = {"wifi0": "2,4 GHz", "wifi1": "5 GHz"}
Radio = tuple[str, str]     # device id, interface


# ----------------------------------------------------------------- pure helpers
def candidates(radio: str, lists: list[list[dict]], width: int) -> list[int]:
    """Channels that every AP supports: 1/6/11, or the 5 GHz blocks without radar (DFS) wait time.

    Without any list all of them are tried: an AP rejects a channel it does not support.
    """
    step = width // 20
    found = [1, 6, 11] if radio == "wifi0" else \
        [c for base, last in ((36, 48), (149, 161)) for c in range(base, last + 1, 4 * step)]
    for channels in lists:
        ok = {c["channel"] for c in channels if not c.get("widths") or width in c["widths"]}
        found = [c for c in found if c in ok]
    return found[::-(-len(found) // MAX_CANDIDATES)] if found else []


def quietest(measured: dict[int, dict[str, float]]) -> int | None:
    """Channel with the lowest utilisation. ``measured``: channel -> AP -> utilisation in percent.

    The worst AP counts as much as the average: a channel that is unusable in one place is no good.
    """
    seen = max((len(v) for v in measured.values()), default=0)
    if not seen:
        return None
    full = {ch: list(v.values()) for ch, v in measured.items() if len(v) == seen}
    return min(full, key=lambda ch: max(full[ch]) + sum(full[ch]) / seen)


# ----------------------------------------------------------------- tuner
class ChannelTuner:
    def __init__(self, ctl: "Controller"):
        self.ctl = ctl
        self.states: dict[str, dict] = {}       # site id -> progress for the UI
        self._tasks: dict[str, asyncio.Task] = {}

    # ------------------------------------------------------------- conditions
    @staticmethod
    def radios(site: Site) -> list[str]:
        """The radios that carry mesh links."""
        if site.hive.backhaul == "lan":
            return []
        return ["wifi0", "wifi1"] if site.hive.mesh_24ghz else ["wifi1"]

    def devices(self, site: Site) -> list[Device]:
        return [d for d in self.ctl.store.site_devices(site.id) if d.mac]

    def wanted(self, site: Site | None) -> bool:
        """Is this a fresh site whose channels nobody has set yet?"""
        if site is None or not self.ctl.store.state.settings.auto_apply:
            return False
        devs = self.devices(site)
        if len(devs) < 2 or any(time.time() - (d.adopted_at or 0) > SETUP_PERIOD for d in devs):
            return False
        radios = self.radios(site)
        for r in radios:
            channel = getattr(site.radio, RADIOS[r]).channel
            if channel != "auto" and not (site.tuned and channel == getattr(site.tuned, RADIOS[r])):
                return False                    # chosen by the user
        return bool(radios) and not (site.tuned and {d.id for d in devs} <= set(site.tuned.devices))

    def missing(self, site: Site) -> list[str]:
        """APs that are offline or not on the LAN."""
        out = []
        for d in self.devices(site):
            rt = self.ctl.runtimes.get(d.id)
            mesh = self.ctl._status(d).get("mesh")
            if not rt or rt.state != "online" or rt.busy or not mesh or mesh.get("uplink_wireless"):
                out.append(d.name)
        return out

    def in_use(self, site: Site) -> bool:
        """Tuned before and the first cables are gone: a new AP simply takes the channels of the site."""
        return bool(site.tuned) and any(self.ctl._status(d).get("mesh", {}).get("uplink_wireless")
                                        for d in self.devices(site))

    # ------------------------------------------------------------- control
    def state(self, site_id: str) -> dict | None:
        return self.states.get(site_id)

    def _set(self, site_id: str, phase: str, **info) -> None:
        self.states[site_id] = {"at": time.time(), "phase": phase, **info}

    def running(self, site_id: str) -> bool:
        t = self._tasks.get(site_id)
        return bool(t and not t.done())

    def schedule(self, site_id: str) -> None:
        """Called after every adoption: tune the site once nothing new was added for a moment."""
        site = self.ctl.store.site(site_id)
        if not self.wanted(site) or self.in_use(site):
            return
        if self.running(site_id):
            if self.states[site_id]["phase"] != "waiting":
                return                          # looks for new APs itself when it is done
            self._tasks[site_id].cancel()
        self._set(site_id, "waiting")
        self._tasks[site_id] = asyncio.create_task(self._automatic(site_id))

    def start(self, site_id: str) -> None:
        """Started by the user, at any time."""
        site = self.ctl.store.site(site_id)
        if self.running(site_id):
            if self.states[site_id]["phase"] != "waiting":
                raise ValueError("Die Abstimmung läuft bereits")
        if site is None or not self.radios(site):
            raise ValueError("Nur mit Mesh nötig")
        if len(self.devices(site)) < 2:
            raise ValueError("Dafür braucht es mindestens zwei APs")
        missing = self.missing(site)
        if missing:
            raise ValueError(f"Nicht am LAN oder gerade beschäftigt: {', '.join(missing)}")
        if self.running(site_id):
            self._tasks[site_id].cancel()
        self._set(site_id, "scan", step=0, steps=0)
        self._tasks[site_id] = asyncio.create_task(self._run(site_id))

    async def stop(self) -> None:
        for t in self._tasks.values():
            t.cancel()
        await asyncio.gather(*self._tasks.values(), return_exceptions=True)

    # ------------------------------------------------------------- run
    async def _automatic(self, site_id: str) -> None:
        await asyncio.sleep(QUIET)
        deadline = time.monotonic() + PATIENCE
        while True:
            site = self.ctl.store.site(site_id)
            if not self.wanted(site) or self.in_use(site):
                self.states.pop(site_id, None)
                return
            missing = self.missing(site)
            if not missing:
                break
            if time.monotonic() > deadline:
                self._fail(site_id, f"Nicht am LAN: {', '.join(missing)}")
                return
            await asyncio.sleep(POLL)
        await self._run(site_id)
        if self.states[site_id]["phase"] == "done":
            self._tasks.pop(site_id, None)
            self.schedule(site_id)              # APs that were adopted in the meantime

    def _fail(self, site_id: str, message: str) -> None:
        self._set(site_id, "failed", message=message)
        self.ctl.event("warn", f"Kanäle nicht abgestimmt: {message}", site_id=site_id)

    async def _run(self, site_id: str) -> None:
        site = self.ctl.store.site(site_id)
        devs = self.devices(site)
        before = site.radio.model_dump()
        self._set(site_id, "scan", step=0, steps=0)     # from here on a new adoption must not restart it
        try:
            best = await self._scan(site, devs)
            site = self.ctl.store.site(site_id)         # may have been edited meanwhile
            if site is None:
                return
            if site.radio.model_dump() != before:
                raise HiveError("Funkeinstellungen wurden währenddessen geändert")
        except Exception as exc:  # noqa: BLE001 - whatever happens, the APs need their channels back
            if not isinstance(exc, HiveError):
                log.exception("channel tuning failed")
            self._fail(site_id, str(exc) or exc.__class__.__name__)
            self.ctl.start_apply(site_id, None, title="Kanäle zurücksetzen")
            return
        for band, channel in best.items():
            getattr(site.radio, band).channel = channel
        site.tuned = ChannelTuning(at=time.time(), devices=[d.id for d in devs], **best)
        self.ctl.store.save()
        self._set(site_id, "apply")
        job = self.ctl.start_apply(site_id, None, title="Kanäle übernehmen")
        while job.status == "running":
            await asyncio.sleep(0.5)
        if job.status != "done":
            self._fail(site_id, "Nicht alle APs haben die Kanäle übernommen")
            return
        self._set(site_id, "done", **best)
        text = " · ".join(f"{label} Kanal {best[b]}" for b, label in (("band24", "2,4 GHz"), ("band5", "5 GHz")) if b in best)
        self.ctl.event("info", f"Kanäle abgestimmt: {text}", site_id=site_id)

    @staticmethod
    async def _measure(sessions: dict[str, HiveSession], channels: dict[Radio, int], off: set[Radio],
                       names: dict[str, str], problems: dict[Radio, str]) -> dict[Radio, list[float]]:
        """Read the utilisation until every radio had enough values in a row on its new channel."""
        values: dict[Radio, list[float]] = {key: [] for key in channels}
        deadline = time.monotonic() + STEP_LIMIT
        while time.monotonic() < deadline and any(len(v) < SETTLE + SAMPLES for k, v in values.items() if k not in off):
            await asyncio.sleep(SAMPLE_GAP)
            texts = await asyncio.gather(*(sessions[did].run(f"show interface {r}") for did, r in values))
            for key, text in zip(values, texts):
                w, ch = P.parse_wifi_detail(text), channels[key]
                if w["channel"] == ch and w["util_total"] is not None:
                    values[key].append(w["util_total"])
                    continue
                values[key].clear()             # (still) restarting
                problems[key] = ("meldet keine Auslastung" if w["channel"] == ch else
                                 f"sendet auf Kanal {w['channel']} statt {ch}" if w["channel"] else
                                 f"nach dem Wechsel auf Kanal {ch} nicht wieder gestartet")
                if time.monotonic() >= deadline and key not in off:
                    log.warning("%s: no value for channel %s on %s:\n%s", names[key[0]], ch, key[1], text)
        return {key: v[-SAMPLES:] for key, v in values.items()}

    async def _scan(self, site: Site, devs: list[Device]) -> dict[str, int]:
        """Measure all candidates on all APs at once -> best channel per band."""
        names = {d.id: d.name for d in devs}
        problems: dict[Radio, str] = {}         # why there is no value
        off: set[Radio] = set()                 # radios without any value: wait for them only once
        plan: dict[str, list[int]] = {}
        measured: dict[str, dict[int, dict[str, float]]] = {r: {} for r in self.radios(site)}
        locks = [self.ctl.device_lock(d.id) for d in sorted(devs, key=lambda d: d.id)]
        for lock in locks:
            await lock.acquire()
        sessions: dict[str, HiveSession] = {}
        try:
            for d in devs:
                self.ctl.runtimes[d.id].busy = "Kanäle werden abgestimmt"
            opened = await asyncio.gather(*(open_session(d.ip, d.username, d.password) for d in devs),
                                          return_exceptions=True)
            sessions = {d.id: s for d, s in zip(devs, opened) if not isinstance(s, BaseException)}
            if len(sessions) < len(devs):
                raise HiveError("Nicht alle APs sind erreichbar")
            for r in measured:
                texts = await asyncio.gather(*(s.run(f"show interface {r} channel") for s in sessions.values()))
                lists = [P.parse_channel_list(t) for t in texts]
                plan[r] = candidates(r, [x for x in lists if x], getattr(site.radio, RADIOS[r]).width)
            steps = max(map(len, plan.values()), default=0)
            for d in devs:                      # should the controller stop now, this stays visible
                d.config_dirty = True
            self.ctl.store.save()
            for i in range(steps):
                self._set(site.id, "scan", step=i + 1, steps=steps)
                now = {r: ch[i] for r, ch in plan.items() if i < len(ch)}
                keys = [(did, r) for did in sessions for r in now]
                results = await asyncio.gather(*(sessions[did].configure(f"interface {r} radio channel {now[r]}")
                                                 for did, r in keys))
                rejected = {key: res.output.strip() for key, res in zip(keys, results) if not res.ok}
                for (did, r), output in rejected.items():
                    problems[did, r] = f"Kanal {now[r]} abgelehnt ({output})"
                    log.warning("%s rejects channel %s on %s: %s", names[did], now[r], r, output)
                keys = [k for k in keys if k not in rejected]
                values = await self._measure(sessions, {k: now[k[1]] for k in keys}, off, names, problems)
                for (did, r), v in values.items():
                    if v:
                        measured[r].setdefault(now[r], {})[did] = sum(v) / len(v)
                    else:
                        off.add((did, r))
        finally:
            await asyncio.gather(*(s.close() for s in sessions.values()), return_exceptions=True)
            for d in devs:
                rt = self.ctl.runtimes.get(d.id)
                if rt:
                    rt.busy = None
            for lock in locks:
                lock.release()
        log.info("channel utilisation in %s: %s", site.name, measured)
        best = {r: quietest(m) for r, m in measured.items()}
        failed = []
        for r in (r for r, ch in best.items() if ch is None):
            why = [f"{names[did]} {text}" for (did, radio), text in problems.items() if radio == r]
            failed.append(f"{LABELS[r]}: {', '.join(why) or 'kein gemeinsamer Kanal'}")
        if len(failed) == len(best):
            raise HiveError(f"Keine Messwerte. {'; '.join(failed)}")
        for text in failed:
            self.ctl.event("warn", f"Kanäle nicht abgestimmt: {text}", site_id=site.id)
        return {RADIOS[r]: ch for r, ch in best.items() if ch is not None}
