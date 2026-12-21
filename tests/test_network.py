"""Mesh paths, client lookup and the speed test."""
import asyncio
from types import SimpleNamespace

import pytest

from app import controller as K
from app import speedtest
from app.models import Device, Site
from app.parsers import _radio_band

MAC = {"p1": "00:19:77:00:01:00", "p2": "00:19:77:00:02:00", "a": "00:19:77:00:03:00",
       "b": "00:19:77:00:03:40", "c": "00:19:77:00:03:80"}      # a, b, c differ in the last byte only


def radio(dev, wifi1=True):
    return MAC[dev][:-2] + f"{int(MAC[dev][-2:], 16) + (0x20 if wifi1 else 0x10):02x}"


def nb(dev, rate, rssi=-60, wifi1=True):
    ch = 44 if wifi1 else 6
    return {"mac": radio(dev, wifi1), "band": _radio_band("", ch), "channel": ch, "rssi": rssi, "tx_rate": rate}


@pytest.fixture
def ctl(tmp_path):
    c = K.Controller(tmp_path)
    c.store.state.sites = [Site(id="s1", name="Test")]
    c.store.state.devices = [Device(id=i, site_id="s1", name=i.upper(), mac=m, ip="10.0.0.1") for i, m in MAC.items()]
    return c


def put(c, dev, portal=None, neighbors=(), clients=(), state="online"):
    mesh = {"is_portal": portal is None, "uplink_wireless": portal is not None,
            "portal_mac": MAC[portal] if portal else None, "hive_neighbors": list(neighbors)}
    c.runtimes[dev] = SimpleNamespace(state=state, status={"mesh": mesh, "clients": list(clients)}, session=None)


def test_owner_with_neighbouring_mac_blocks(ctl):
    devs = ctl.store.state.devices
    for dev in MAC:
        assert ctl._owner(radio(dev), devs).id == dev
        assert ctl._owner(radio(dev, wifi1=False), devs).id == dev
    assert ctl._owner(None, devs) is None and ctl._owner("aa:bb:cc:00:00:01", devs) is None


def test_mesh_chain_prefers_least_airtime(ctl):
    # c hears the portal directly but slowly; c -> b -> a -> p1 is much faster
    put(ctl, "p1", neighbors=[nb("a", 780)])
    put(ctl, "a", "p1", [nb("p1", 780), nb("b", 650), nb("p1", 130, wifi1=False)])
    put(ctl, "b", "p1", [nb("a", 650), nb("c", 520)])
    put(ctl, "c", "p1", [nb("b", 520), nb("p1", 6, -88)])
    paths = ctl.mesh_paths("s1")
    assert [h["to"] for h in paths["c"]] == ["b", "a", "p1"]
    assert [h["to"] for h in paths["a"]] == ["p1"]
    assert [x["band"] for x in paths["a"][0]["links"]] == ["5", "2.4"]      # both bands of the same hop
    assert "p1" not in paths
    up = {n["id"]: n["uplink"] for n in ctl.topology("s1")["nodes"]}
    assert up["c"]["to"] == "b" and up["p1"] is None


def test_mesh_path_ends_at_the_reported_portal(ctl):
    put(ctl, "p1", neighbors=[nb("a", 780)])
    put(ctl, "p2")
    put(ctl, "a", "p2", [nb("p1", 780), nb("p2", 400)])
    assert [h["to"] for h in ctl.mesh_paths("s1")["a"]] == ["p2"]


def test_mesh_path_skips_offline_and_unlinked_aps(ctl):
    put(ctl, "p1")
    put(ctl, "a", "p1", [nb("p1", 780)], state="offline")
    put(ctl, "b", "p1", [nb("a", 650)])
    assert ctl.mesh_paths("s1") == {}


def test_client_path(ctl, monkeypatch):
    old = {"mac": "aa:aa:aa:aa:aa:01", "ip": "10.0.0.50", "assoc_time": "01:10:23", "rssi": -80}
    new = {**old, "assoc_time": "00:00:12", "rssi": -55}
    put(ctl, "p1", clients=[old])
    put(ctl, "a", "p1", [nb("p1", 780)], clients=[new])
    arp = {}
    monkeypatch.setattr(K, "read_arp_table", lambda: arp)
    r = ctl.client_path("10.0.0.50")
    assert r["client"]["rssi"] == -55 and [h["id"] for h in r["hops"]] == ["a", "p1"]
    # the station table can lack the IP: the ARP cache still knows the MAC
    for c in (old, new):
        c["ip"] = "0.0.0.0"
    arp["10.0.0.50"] = old["mac"]
    assert ctl.client_path("10.0.0.50")["hops"][0]["id"] == "a"
    assert ctl.client_path("10.0.0.99") == {"client": None, "hops": [], "manual": False}
    # behind Docker's NAT the address says nothing: the user picks the device
    r = ctl.client_path("172.17.0.1", mac=old["mac"])
    assert r["manual"] and r["hops"][0]["id"] == "a"
    assert not ctl.client_path("10.0.0.50", mac="bb:bb:bb:bb:bb:01")["manual"]


def test_speedtest_session_ends_without_its_browser(monkeypatch):
    now = [100.0]
    monkeypatch.setattr(speedtest, "monotonic", lambda: now[0])
    st = speedtest.SpeedTest()
    s = st.open()

    async def body():
        for _ in range(3):
            yield b"x" * 1000

    async def run():
        await speedtest.upload(s, body())
        gen = speedtest.download(s)
        assert len(await anext(gen)) == len(speedtest.CHUNK)
        now[0] += speedtest.IDLE_SECONDS + 1
        assert [x async for x in gen] == []
    asyncio.run(run())
    assert s.up_bytes == 3000 and st.get(s.id) is None


def test_speedtest_session_limit_and_close():
    st = speedtest.SpeedTest()
    all_ = [st.open() for _ in range(speedtest.MAX_SESSIONS)]
    with pytest.raises(ValueError):
        st.open()
    st.close(all_[0].id)
    assert not all_[0].alive and st.open()


def test_speedtest_download_can_be_cancelled():
    """The browser disconnects: nothing waits on the socket any more, the stream must still stop."""
    s = speedtest.SpeedTest().open()

    async def pump():
        async for _ in speedtest.download(s):
            pass

    async def run():
        task = asyncio.create_task(pump())
        await asyncio.sleep(0.01)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
    asyncio.run(run())
    assert s.alive
