"""Common channel for all APs right after the setup."""
import asyncio
import time
from types import SimpleNamespace

import pytest

from app import controller as K
from app import provision as PV
from app import tuning as T
from app.configgen import generate, mask, has_secret, secret_hash
from app.models import Device, Settings, Site, State
from app.ssh import HiveConnectError

CH24 = [{"channel": c, "widths": [20]} for c in range(1, 14)]
CH5 = [{"channel": c, "widths": [20, 40, 80]} for c in (36, 40, 44, 48, 52, 56, 60, 64, 100, 104)]
# utilisation per AP and channel: 6 is quiet at a, but unusable at b
UTIL = {"a": {1: 30, 6: 5, 11: 20, 36: 40, 44: 10}, "b": {1: 35, 6: 90, 11: 22, 36: 12, 44: 9}}


class FakeAp:
    """Knows its current channels and answers like HiveOS."""
    rejects, restart, delay, util, lists = (), 0, 0, True, True     # restart: queries until a radio is back

    def __init__(self, dev, fail=False):
        self.dev, self.channel, self.log, self.closed, self.fail = dev, {}, [], False, fail
        self.gone = {}

    async def configure(self, cmd):
        self.log.append(cmd)
        _, radio, _, _, ch = cmd.split()
        if int(ch) in self.rejects:
            return SimpleNamespace(ok=False, output="  is not in the available channel list.")
        self.channel[radio], self.gone[radio] = int(ch), self.restart + self.delay
        return SimpleNamespace(ok=True, output="")

    async def run(self, cmd):
        if self.fail:
            raise HiveConnectError("weg")
        if cmd.endswith(" channel"):
            if not self.lists:
                return "unreadable"
            chans = CH24 if "wifi0" in cmd else CH5
            return "\n".join(f"Channel {c['channel']:3}: 1  MHz 11ac {' '.join(map(str, c['widths']))}" for c in chans)
        radio = cmd.split()[-1]
        self.gone[radio] -= 1
        if 0 <= self.gone[radio] < self.restart:                # starts after "delay" queries
            return "Mode=dual; Freq(Chan)=Down;"
        ch = self.channel[radio]
        return f"Mode=dual; Freq(Chan)=5000Mhz({ch});" + (f" Total utilization={UTIL[self.dev][ch]}%;" if self.util else "")

    async def close(self):
        self.closed = True


@pytest.fixture
def ctl(tmp_path, monkeypatch):
    for name in ("QUIET", "POLL", "SAMPLE_GAP"):
        monkeypatch.setattr(T, name, 0.0)
    c = K.Controller(tmp_path)
    c.store.state.sites = [Site(id="s1", name="Test")]
    c.store.state.devices = [Device(id=i, site_id="s1", name=f"AP {i}", mac=f"00:19:77:00:0{n}:00", ip=i, password="x",
                                    adopted_at=time.time()) for n, i in enumerate("ab")]
    for d in c.store.state.devices:
        c.runtimes[d.id] = SimpleNamespace(state="online", busy=None, session=None,
                                           status={"mesh": {"is_portal": True, "uplink_wireless": False}})
    c.aps, c.applied = {}, []

    async def open_session(ip, *_a, **_k):
        c.aps[ip] = FakeAp(ip, fail=ip in getattr(c, "broken", ()))
        return c.aps[ip]

    def start_apply(site_id, ids=None, title=None):
        r = c.store.site(site_id).radio
        c.applied.append((title, r.band24.channel, r.band5.channel))
        return SimpleNamespace(status="done")
    monkeypatch.setattr(T, "open_session", open_session)
    monkeypatch.setattr(c, "start_apply", start_apply)
    return c


def finish(c, action):
    async def go():
        action()
        while c.tuner.running("s1"):
            await asyncio.sleep(0)
        await asyncio.sleep(0)
    asyncio.run(asyncio.wait_for(go(), 5))
    return c.tuner.state("s1")


def test_candidates():
    assert T.candidates("wifi0", [CH24, CH24[:11]], 20) == [1, 6, 11]
    assert T.candidates("wifi0", [CH24, CH24[:10]], 20) == [1, 6]               # every AP must support it
    assert T.candidates("wifi1", [CH5], 40) == [36, 44]                         # no DFS channels
    assert T.candidates("wifi1", [CH5], 80) == [36]
    us = CH5 + [{"channel": c, "widths": [20, 40, 80]} for c in (149, 153, 157, 161)]
    assert T.candidates("wifi1", [us], 40) == [36, 44, 149, 157]
    assert len(T.candidates("wifi1", [us], 20)) == T.MAX_CANDIDATES
    assert T.candidates("wifi0", [], 20) == [1, 6, 11] and T.candidates("wifi1", [], 40) == [36, 44, 149, 157]


def test_quietest():
    assert T.quietest({ch: {"a": UTIL["a"][ch], "b": UTIL["b"][ch]} for ch in (1, 6, 11)}) == 11
    assert T.quietest({1: {"a": 3}, 6: {"a": 9, "b": 9}}) == 6                  # 1 was not measured everywhere
    assert T.quietest({}) is None and T.quietest({1: {}}) is None


def test_automatic_tuning_after_adoption(ctl):
    st = finish(ctl, lambda: ctl.tuner.schedule("s1"))
    assert st["phase"] == "done" and (st["band24"], st["band5"]) == (11, 44)
    assert ctl.applied == [("Kanäle übernehmen", 11, 44)]
    assert ctl.aps["a"].log == ctl.aps["b"].log                                 # all APs change together
    assert all(a.closed for a in ctl.aps.values()) and not ctl.runtimes["a"].busy
    saved = State.model_validate_json(ctl.store.path.read_text())
    assert saved.sites[0].radio.band5.channel == 44 and saved.sites[0].tuned.devices == ["a", "b"]
    assert not ctl.tuner.wanted(ctl.store.site("s1"))                           # once is enough
    assert not any(ctl.device_lock(i).locked() for i in "ab")


def test_new_ap_on_the_lan_is_included_but_not_once_cables_are_gone(ctl):
    finish(ctl, lambda: ctl.tuner.schedule("s1"))
    site = ctl.store.site("s1")
    site.tuned.devices = ["a"]
    assert ctl.tuner.wanted(site) and not ctl.tuner.in_use(site)
    ctl.runtimes["b"].status["mesh"] = {"uplink_wireless": True}
    ctl.applied.clear()
    finish(ctl, lambda: ctl.tuner.schedule("s1"))
    assert ctl.applied == []


@pytest.mark.parametrize("change", [
    lambda c, s: setattr(s.hive, "backhaul", "lan"),
    lambda c, s: setattr(s.radio.band5, "channel", 40),                         # chosen by the user
    lambda c, s: setattr(c.store.state.devices[0], "adopted_at", time.time() - 86400),   # in operation
    lambda c, s: setattr(c.store.state.settings, "auto_apply", False),
    lambda c, s: c.store.state.devices.pop(),                                   # a single AP
])
def test_no_automatic_tuning(ctl, change):
    change(ctl, ctl.store.site("s1"))
    assert finish(ctl, lambda: ctl.tuner.schedule("s1")) is None and ctl.applied == []


def test_waits_for_the_lan_and_gives_up(ctl, monkeypatch):
    monkeypatch.setattr(T, "PATIENCE", 0.0)
    ctl.runtimes["b"].state = "offline"
    st = finish(ctl, lambda: ctl.tuner.schedule("s1"))
    assert st["phase"] == "failed" and "AP b" in st["message"] and ctl.applied == []


def test_manual_start(ctl):
    site = ctl.store.site("s1")
    site.hive.mesh_24ghz = False
    site.radio.band5.channel = 36
    ctl.store.state.devices[0].adopted_at = 0
    st = finish(ctl, lambda: ctl.tuner.start("s1"))
    assert st["phase"] == "done" and st["band5"] == 44 and "band24" not in st
    assert site.radio.band24.channel == "auto"
    ctl.runtimes["a"].status["mesh"] = {"uplink_wireless": True}
    with pytest.raises(ValueError, match="AP a"):
        ctl.tuner.start("s1")


def test_failure_gives_the_aps_their_channels_back(ctl):
    ctl.broken = ("b",)
    st = finish(ctl, lambda: ctl.tuner.schedule("s1"))
    assert st["phase"] == "failed" and ctl.applied == [("Kanäle zurücksetzen", "auto", "auto")]
    assert all(a.closed for a in ctl.aps.values()) and ctl.store.site("s1").tuned is None
    assert not any(ctl.device_lock(i).locked() for i in "ab")


class CliSession:
    """Answers "show running-config" and records everything else."""

    def __init__(self, running=()):
        self.running, self.log, self.channels = list(running), [], ""

    async def run(self, cmd, **_k):
        self.log.append(cmd)
        if cmd == "show running-config":
            return "\n".join(self.running)
        return self.channels if cmd.endswith(" channel") else ""


@pytest.mark.parametrize("dirty", [True, False])
def test_channels_that_are_already_running_are_saved(dirty):
    """The last candidate wins: it is still set on the AP, so nothing differs - but a reboot would lose it."""
    site = Site(name="Test")
    site.radio.band24.channel, site.radio.band5.channel = 11, 44
    dev = Device(site_id=site.id, name="AP a", ip="a", password=site.device_password, config_dirty=dirty)
    lines = generate(site, dev)
    dev.applied_secrets = {mask(x): secret_hash(x) for x in lines if has_secret(x)}
    s = CliSession(lines)
    info = asyncio.run(PV.provision(site, dev, Settings(), session=s))
    assert info.ok and info.commands == 0 and not dev.config_dirty
    assert ("save config" in s.log) is dirty


def test_adoption_does_not_restart_a_measurement_that_is_connecting(ctl, monkeypatch):
    phases, connect = [], T.open_session

    async def open_session(ip, *a, **k):
        ctl.tuner.schedule("s1")                                                # another AP is adopted right now
        phases.append(ctl.tuner.state("s1")["phase"])
        await asyncio.sleep(0)
        return await connect(ip, *a, **k)
    monkeypatch.setattr(T, "open_session", open_session)
    st = finish(ctl, lambda: ctl.tuner.schedule("s1"))
    assert phases == ["scan", "scan"] and st["phase"] == "done"


def test_empty_channel_list_is_read_again(ctl):
    async def go():
        rt = K.DeviceRuntime(ctl, "a")
        await rt.stop()
        rt.session = CliSession()
        dev = ctl.store.device("a")
        await rt.poll(dev)                                                      # the radios are just restarting
        assert rt.channels == {"wifi0": [], "wifi1": []}
        rt.session.channels = "Channel  36: 5180  MHz 11ac 20 40U 80"
        await rt.poll(dev)
        assert [c["channel"] for c in rt.channels["wifi1"]] == [36]
        rt.session.log.clear()
        await rt.poll(dev)
        assert "show interface wifi1 channel" not in rt.session.log             # known now
    asyncio.run(go())


@pytest.mark.parametrize("delay", [0, 2])                                       # new channel is shown before the restart
def test_waits_until_the_radios_are_back(ctl, monkeypatch, delay):
    monkeypatch.setattr(FakeAp, "restart", 20)
    monkeypatch.setattr(FakeAp, "delay", delay)
    st = finish(ctl, lambda: ctl.tuner.schedule("s1"))
    assert st["phase"] == "done" and (st["band24"], st["band5"]) == (11, 44)


def test_unreadable_channel_lists_and_rejected_channels(ctl, monkeypatch):
    monkeypatch.setattr(FakeAp, "lists", False)
    monkeypatch.setattr(FakeAp, "rejects", (44, 149, 157))
    st = finish(ctl, lambda: ctl.tuner.schedule("s1"))
    assert st["phase"] == "done" and (st["band24"], st["band5"]) == (11, 36)


@pytest.mark.parametrize("attr, value, text", [
    ("rejects", (1, 6, 11, 36, 44), "AP a Kanal 44 abgelehnt (is not in the available channel list.)"),
    ("restart", 10 ** 6, "AP a nach dem Wechsel auf Kanal 36 nicht wieder gestartet"),
    ("util", False, "AP b meldet keine Auslastung"),
])
def test_failure_names_the_reason(ctl, monkeypatch, attr, value, text):
    monkeypatch.setattr(T, "STEP_LIMIT", 0.05)
    monkeypatch.setattr(FakeAp, attr, value)
    st = finish(ctl, lambda: ctl.tuner.schedule("s1"))
    assert st["phase"] == "failed" and st["message"].startswith("Keine Messwerte. 2,4 GHz: AP a ") and text in st["message"]
    assert ctl.applied == [("Kanäle zurücksetzen", "auto", "auto")]


def test_one_band_without_values_is_reported(ctl, monkeypatch):
    monkeypatch.setattr(FakeAp, "rejects", (1, 6, 11))
    st = finish(ctl, lambda: ctl.tuner.schedule("s1"))
    assert st["phase"] == "done" and st["band5"] == 44 and "band24" not in st
    assert any(e["level"] == "warn" and "2,4 GHz: AP a Kanal 11 abgelehnt" in e["msg"] for e in ctl.events)
