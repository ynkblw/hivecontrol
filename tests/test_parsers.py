from app import parsers as p
from app.ssh import apply_backspaces, classify_config_output, normalise

IFACES = """State=Operational state; Chan=Channel;
Radio=Radio profile; U=up; D=down;

Name           MAC addr      Mode       State  Chan(Width)  VLAN   Radio       Hive                  SSID
----------- -------------- ------------ ----- ------------- ---- ----------- -------------------- ----------
Mgt0        0019:7711:2280    -           U     -              1      -            office              -
Eth1        0019:7711:2281 access         D     -              -      -            office              -
Wifi0       0019:7711:2290 access         U   Down*(20MHz)     -   ahc-24             -                -
Wifi1       0019:7711:22a0 dual           U     36*(80MHz)     -   ahc-5g             -                -
Wifi1.2     0019:7711:22a4 access         U     36*(80MHz)     -   ahc-5g          office          "Test Net"
"""

STATIONS = """Chan=channel number; Pow=Power in dBm;
A-Mode=Authentication mode; Cipher=Encryption mode;
A-Time=Associated time; Auth=Authenticated;
UPID=User profile Identifier; Phymode=Physical mode;

Ifname=wifi1.1, Ifindex=17, SSID=Office WiFi:
Mac Addr       IP Addr         Chan Tx Rate Rx Rate Pow(SNR)  A-Mode     Cipher  A-Time   VLAN Auth UPID Phymode
-------------- --------------- ---- ------- ------- -------- ---------- ------- -------- ---- ---- ---- -------
a4c3:f047:1122 192.168.1.50      36    866M    780M -55(40)  wpa2-psk   aes     00:10:23    1  Yes    0   11ac
b8e8:5632:aabb 192.168.1.51      36     54M     24M -78(17)  wpa2-psk   aes ccmp 01:10:23    1  Yes    0   11ac

Ifname=wifi0.1, Ifindex=13, SSID=Guest:
Mac Addr       IP Addr         Chan Tx Rate Rx Rate Pow(SNR)  A-Mode     Cipher  A-Time   VLAN Auth UPID Phymode
-------------- --------------- ---- ------- ------- -------- ---------- ------- -------- ---- ---- ---- -------
0024:d7a8:1234 10.1.1.20         11     72M      6M -60(35)  open       none    00:05:25   20  Yes   20   11ng
"""

HIVE_NB = """Chan=channel number; Pow=Power in dBm;

Mac Addr         Ifname  Chan   Tx Rate Rx Rate Pow(SNR)         A-Mode   Cipher Conn-Time   Hstate Phymode Chan-width Hive
-------------- -------- ------- ------- ------- -------- -------------- -------- --------- -------- ------- ---------- ----
0019:7733:4400 wifi1.1      36    585M    650M -48(47)        psk      aes    00:12:44     Auth    11ac      80     office

Total neighbor count: 1
"""


def test_interfaces():
    rows = p.parse_interfaces(IFACES)
    assert rows[0]["name"] == "mgt0" and rows[0]["hive"] == "office"
    wifi1 = next(r for r in rows if r["name"] == "wifi1")
    assert wifi1["channel"] == 36 and wifi1["width"] == 80 and wifi1["mode"] == "dual"
    assert rows[-1]["ssid"] == "Test Net"
    assert next(r for r in rows if r["name"] == "wifi0")["channel"] is None


def test_stations():
    st = p.parse_stations(STATIONS)
    assert len(st) == 3
    assert st[0]["mac"] == "a4:c3:f0:47:11:22" and st[0]["rssi"] == -55 and st[0]["snr"] == 40
    assert st[0]["ssid"] == "Office WiFi" and st[0]["band"] == "5" and st[0]["tx_rate"] == 866
    assert st[1]["cipher"] == "aes ccmp" and st[1]["rssi"] == -78
    assert st[2]["ssid"] == "Guest" and st[2]["band"] == "2.4" and st[2]["vlan"] == "20"


def test_hive_neighbors():
    nb = p.parse_hive_neighbors(HIVE_NB)
    assert nb == [{**nb[0]}] and nb[0]["mac"] == "00:19:77:33:44:00" and nb[0]["rssi"] == -48 and nb[0]["hive"] == "office"
    assert nb[0]["band"] == "5"


def test_hive_neighbor_band_24ghz():
    text = HIVE_NB.replace("Wifi1", "Wifi0").replace("wifi1", "wifi0")
    assert p.parse_hive_neighbors(text)[0]["band"] == "2.4"
    # without an interface column the channel decides
    assert p._radio_band("", 6) == "2.4" and p._radio_band("", 36) == "5" and p._radio_band("", None) is None


def test_amrp():
    a = p.parse_amrp("Version 5, Hive(hive0) mgt0 192.168.1.11(cfg)\nPortal: self(eth0)\n")
    assert a["is_portal"] and a["hive"] == "hive0"
    b = p.parse_amrp("Version 5, Hive(office) mgt0 192.168.1.11(cfg)\nPortal: 0019:7733:4400(wifi1.1)\n")
    assert not b["is_portal"] and b["portal_mac"] == "00:19:77:33:44:00" and b["uplink_wireless"]
    n = p.parse_amrp_neighbors("eth0:\n    0019:7733:4400 192.168.1.10 recv 2 sec ago\n    0019:7711:2280 192.168.1.12 recv 1 sec ago\nwifi1.1:\n")
    assert len(n) == 2 and n[1]["ip"] == "192.168.1.12" and not n[0]["wireless"]


def test_misc():
    assert p.parse_uptime("0 weeks, 3 days, 18 hours, 4 minutes, 23 seconds") == 3 * 86400 + 18 * 3600 + 4 * 60 + 23
    v = p.parse_version("Version:            HiveOS 10.5r2 build-277009\nPlatform:           AP230\nUptime:             0 weeks, 0 days, 0 hours, 1 minutes, 2 seconds")
    assert v["firmware"] == "10.5r2" and v["platform"] == "AP230" and v["uptime"] == 62
    hw = p.parse_hw_info("Ethernet MAC address:         0019:7755:6600\nSerial number:                01234567890123\nProduct name:                 AP230\n")
    assert hw["mac"] == "00:19:77:55:66:00" and hw["model"] == "AP230"
    ch = p.parse_channel_list("Channel  36: 5180  MHz 11ac 20 40U 80                Channel  40: 5200  MHz 11ac 20 40L 80\nChannel 165: 5825  MHz 11ac 20")
    assert [c["channel"] for c in ch] == [36, 40, 165] and ch[0]["widths"] == [20, 40, 80]
    acsp = p.parse_acsp("Wifi0     Disable(Link down)    Down             20            Disable(Link down)    Down          Channel:No  Power:No \nWifi1     Enable                157              20            Enable                10            Channel:No  Power:No ")
    assert acsp["wifi1"]["channel"] == 157 and acsp["wifi1"]["tx_power"] == 10 and acsp["wifi0"]["channel"] is None
    assert p.parse_cpu("CPU total utilization:                1.485%") == 1.485
    assert p.parse_memory("Total Memory:       249360 KB\nFree Memory:        120268 KB\nUsed Memory:        129092 KB")["used_pct"] == 51.8


def test_ssh_helpers():
    raw = b"line1\r\n --More-- " + b"\x08" * 10 + b" " * 10 + b"\x08" * 10 + b"        CAVC\r\n"
    assert normalise(raw) == "line1\n        CAVC\n"
    assert apply_backspaces("ab\x08c") == "ac"
    assert classify_config_output("") == (True, False)
    assert classify_config_output("WARNING: There are ethernet interface(s)") == (True, True)
    assert classify_config_output("          ^-- unknown keyword or invalid input") == (False, False)


def test_prompt_after_pager():
    from app.ssh import PROMPT_RE
    raw = b"capwap client silent interval 900\r\n --More-- " + b"\x08" * 10 + b" " * 10 + b"\x08" * 10 + b"AP-Lager-2#"
    assert PROMPT_RE.search(raw).group(1) == b"AP-Lager-2"
    assert normalise(raw).split("\n")[-1] == "AP-Lager-2#"
    assert PROMPT_RE.search(b"hostname X\r\r\nX#X#").group(1) == b"X"
    assert PROMPT_RE.search(b"AH-1#show running-config") is None


AMRP_LAN = """-------------------------------------------------------------------------------
Version 5, Hive(office) mgt0 192.168.1.11(cfg)
Portal: self(eth0)
My DA: 192.168.1.10
-------------------------------------------------------------------------------
"""
AMRP_MESH = """-------------------------------------------------------------------------------
Version 5, Hive(office) mgt0 192.168.1.11(cfg)
Portal: 192.168.1.10(0019:7733:4400) ifp 0019:7733:4400
My DA: 192.168.1.10
-------------------------------------------------------------------------------
"""
AMRP_NB_MESH = """wifi1.1:
    0019:7733:4420 192.168.1.10   TWO-WAY cost mine/peer(6/50) lastRx-u/b(1/1 sec) flip(1/0/2)
"""


def test_amrp_portal_and_mesh_point():
    from app.parsers import parse_amrp, parse_amrp_neighbors
    lan = parse_amrp(AMRP_LAN)
    assert lan["is_portal"] and not lan["uplink_wireless"] and lan["hive"] == "office"
    assert lan["portal_interface"] == "eth0"
    mesh = parse_amrp(AMRP_MESH)
    assert not mesh["is_portal"] and mesh["uplink_wireless"]
    assert mesh["portal_mac"] == "00:19:77:33:44:00" and mesh["portal_ip"] == "192.168.1.10"
    nb = parse_amrp_neighbors(AMRP_NB_MESH)
    assert nb and nb[0]["wireless"] and nb[0]["mac"] == "00:19:77:33:44:20"


def test_fixed_values_are_marked_with_an_asterisk():
    auto = p.parse_wifi_detail("Freq(Chan)=5180Mhz(36);    EIRP power=28.01dBm(19dBm + 6.00dBi + 3.01dBi);")
    fixed = p.parse_wifi_detail("Freq(Chan)=5180Mhz(36*);    EIRP power=28.01*dBm(19dBm + 6.00dBi + 3.01dBi);")
    assert auto == fixed and fixed["channel"] == 36 and fixed["frequency"] == 5180
    assert fixed["eirp"] == 28.01 and fixed["tx_power"] == 19
    assert p.parse_wifi_detail("Freq(Chan)=Down;")["channel"] is None
