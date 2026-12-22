"""Parsers for HiveOS ``show`` command output."""
from __future__ import annotations

import re
import shlex


def norm_mac(mac: str | None) -> str | None:
    """Return a MAC address as ``aa:bb:cc:dd:ee:ff`` (accepts HiveOS ``aabb:ccdd:eeff``)."""
    if not mac:
        return None
    hexdigits = re.sub(r"[^0-9a-fA-F]", "", mac)
    if len(hexdigits) != 12:
        return None
    hexdigits = hexdigits.lower()
    return ":".join(hexdigits[i:i + 2] for i in range(0, 12, 2))


def hive_mac(mac: str) -> str:
    """Return a MAC in HiveOS notation ``aabb:ccdd:eeff``."""
    h = re.sub(r"[^0-9a-fA-F]", "", mac).lower()
    return f"{h[0:4]}:{h[4:8]}:{h[8:12]}"


def _colon_pairs(text: str) -> dict[str, str]:
    out: dict[str, str] = {}
    for line in text.splitlines():
        if ":" not in line:
            continue
        k, v = line.split(":", 1)
        out[k.strip()] = v.strip()
    return out


def parse_hw_info(text: str) -> dict:
    d = _colon_pairs(text)
    return {
        "mac": norm_mac(d.get("Ethernet MAC address")),
        "serial": d.get("Serial number"),
        "model": d.get("Product name"),
        "hw_revision": d.get("Hardware revision"),
        "manufacturing_date": d.get("Manufacturing date"),
    }


def parse_uptime(value: str) -> int | None:
    if not value:
        return None
    total = 0
    found = False
    for num, unit in re.findall(r"(\d+)\s+(week|day|hour|minute|second)s?", value):
        found = True
        n = int(num)
        total += n * {"week": 604800, "day": 86400, "hour": 3600, "minute": 60, "second": 1}[unit]
    return total if found else None


def parse_version(text: str) -> dict:
    d = _colon_pairs(text)
    version = d.get("Version", "")
    m = re.match(r"HiveOS\s+(\S+)(?:\s+build-(\d+))?", version)
    return {
        "firmware": m.group(1) if m else version or None,
        "build": m.group(2) if m else None,
        "platform": d.get("Platform"),
        "uptime": parse_uptime(d.get("Uptime", "")),
    }


def _dash_spans(dash_line: str) -> list[tuple[int, int]]:
    return [(m.start(), m.end()) for m in re.finditer(r"-+", dash_line)]


def parse_table(lines: list[str], header_idx: int) -> list[dict]:
    """Parse a fixed-width HiveOS table whose header is at ``header_idx`` and
    whose dash separator line follows directly. Rows end at an empty line."""
    header = lines[header_idx]
    dashes = lines[header_idx + 1]
    spans = _dash_spans(dashes)
    if not spans:
        return []
    # column names: header text between the starts of consecutive spans
    names: list[str] = []
    for i, (s, _e) in enumerate(spans):
        end = spans[i + 1][0] if i + 1 < len(spans) else len(header)
        names.append(header[s:end].strip())
    rows: list[dict] = []
    for line in lines[header_idx + 2:]:
        if not line.strip():
            break
        if re.match(r"^\s*-{3,}", line):
            continue
        tokens = line.split()
        if len(tokens) == len(names):
            rows.append(dict(zip(names, tokens)))
            continue
        # positional fallback (values containing spaces)
        row: dict[str, str] = {}
        for i, (s, _e) in enumerate(spans):
            end = spans[i + 1][0] if i + 1 < len(spans) else len(line)
            row[names[i]] = line[s:end].strip()
        # fix values split across column borders: re-split last column overflow
        rows.append(row)
    return rows


def find_header(lines: list[str], startswith: str, start: int = 0) -> int | None:
    for i in range(start, len(lines) - 1):
        if lines[i].strip().startswith(startswith) and re.match(r"^\s*-{2,}", lines[i + 1]):
            return i
    return None


def parse_interfaces(text: str) -> list[dict]:
    lines = text.splitlines()
    idx = find_header(lines, "Name")
    if idx is None:
        return []
    out = []
    for line in lines[idx + 2:]:
        if not line.strip():
            break
        parts = line.split()
        if len(parts) < 9:
            continue
        name, mac, mode, state, chan, vlan, radio, hive = parts[:8]
        ssid = " ".join(parts[8:])
        chan_val, width = None, None
        m = re.match(r"([^()]+)\((\d+)MHz\)", chan)
        if m:
            chan_val, width = m.group(1), int(m.group(2))
        elif chan != "-":
            chan_val = chan
        channel_num = None
        if chan_val:
            mm = re.match(r"(\d+)", chan_val)
            if mm:
                channel_num = int(mm.group(1))
        out.append({
            "name": name.lower(),
            "mac": norm_mac(mac),
            "mode": None if mode == "-" else mode,
            "up": state == "U",
            "channel": channel_num,
            "channel_raw": chan_val,
            "width": width,
            "vlan": None if vlan == "-" else vlan,
            "radio_profile": None if radio == "-" else radio,
            "hive": None if hive == "-" else hive,
            "ssid": None if ssid in ("-", "") else ssid.strip('"'),
        })
    return out


def parse_kv_detail(text: str) -> dict[str, str]:
    """Parse ``Key=Value; Key2=Value2;`` style detail output."""
    out: dict[str, str] = {}
    for line in text.splitlines():
        if "=" not in line:
            continue
        for part in line.split(";"):
            if "=" not in part:
                continue
            k, v = part.split("=", 1)
            k = k.strip()
            if k and k not in out:
                out[k] = v.strip()
    return out


def _num(value: str | None, cast=float):
    if value is None:
        return None
    m = re.search(r"-?\d+(?:\.\d+)?", value)
    if not m:
        return None
    try:
        return cast(float(m.group(0))) if cast is int else cast(m.group(0))
    except ValueError:
        return None


def parse_wifi_detail(text: str) -> dict:
    d = parse_kv_detail(text)
    freq = d.get("Freq(Chan)", "")
    channel = None
    freq_mhz = None
    m = re.match(r"(\d+)Mhz\((\d+)\*?\)", freq)      # "5180Mhz(36*)": the asterisk marks a fixed channel
    if m:
        freq_mhz, channel = int(m.group(1)), int(m.group(2))
    eirp = d.get("EIRP power", "")
    tx_power = None
    m = re.search(r"\((\d+(?:\.\d+)?)dBm", eirp)
    if m:
        tx_power = float(m.group(1))
    return {
        "mode": d.get("Mode"),
        "admin_up": d.get("Admin state") == "enabled",
        "oper_up": d.get("Operational state") == "up",
        "channel": channel,
        "frequency": freq_mhz,
        "eirp": _num(eirp) if eirp and "Down" not in eirp else None,
        "tx_power": tx_power,
        "noise_floor": _num(d.get("Noise floor"), int),
        "width": _num(d.get("Channel width"), int),
        "phymode": d.get("Phymode"),
        "radio_profile": d.get("Radio profile"),
        "max_clients": _num(d.get("Max clients number"), int),
        "util_total": _num(d.get("Total utilization"), int),
        "util_tx": _num(d.get("Tx utilization"), int),
        "util_rx": _num(d.get("Rx utilization"), int),
        "util_interference": _num(d.get("Interference utilization"), int),
        "crc_error_pct": _num(d.get("CRC error airtime percent")),
        "backhaul_failover": d.get("Backhaul failover"),
    }


def parse_eth_detail(text: str) -> dict:
    d = parse_kv_detail(text)
    return {
        "mode": d.get("Mode"),
        "admin_up": d.get("Admin state") == "enabled",
        "oper_up": d.get("Operational state") == "up",
        "duplex": d.get("Duplex"),
        "speed": d.get("Speed"),
        "native_vlan": d.get("Native-vlan"),
        "mac": norm_mac(d.get("MAC addr")),
    }


def parse_mgt0(text: str) -> dict:
    d = parse_kv_detail(text)
    gw = None
    m = re.search(r"Default Gateway:\s*([\d.]+)", text)
    if m:
        gw = m.group(1)
    return {
        "ip": d.get("IP addr"),
        "netmask": d.get("Netmask"),
        "gateway": gw,
        "dhcp": "DHCP client=enabled" in text,
        "vlan": d.get("VLAN id"),
        "native_vlan": d.get("Native vlan id"),
        "mac": norm_mac(d.get("MAC addr")),
    }


def parse_acsp(text: str) -> dict[str, dict]:
    out: dict[str, dict] = {}
    for line in text.splitlines():
        m = re.match(r"^(Wifi\d)\s+(.+?)\s{2,}(\S+)\s+(\S+)\s+(.+?)\s{2,}(\S+)\s+", line)
        if not m:
            continue
        name = m.group(1).lower()
        chan = m.group(3)
        out[name] = {
            "channel_state": m.group(2).strip(),
            "channel": int(chan) if chan.isdigit() else None,
            "width": int(m.group(4)) if m.group(4).isdigit() else None,
            "power_state": m.group(5).strip(),
            "tx_power": int(m.group(6)) if m.group(6).lstrip("-").isdigit() else None,
        }
    return out


def parse_pow_snr(value: str) -> tuple[int | None, int | None]:
    m = re.match(r"\s*(-?\d+)\s*\(\s*(-?\d+)\s*\)", value or "")
    if m:
        return int(m.group(1)), int(m.group(2))
    m = re.match(r"\s*(-?\d+)", value or "")
    if m:
        return int(m.group(1)), None
    return None, None


def _rate(value: str | None) -> float | None:
    if not value:
        return None
    m = re.match(r"([\d.]+)\s*([MKG]?)", value)
    if not m:
        return None
    v = float(m.group(1))
    unit = m.group(2)
    if unit == "K":
        v /= 1000
    elif unit == "G":
        v *= 1000
    return v


def _get(row: dict, *names: str) -> str | None:
    for n in names:
        if n in row and row[n] not in (None, ""):
            return row[n]
    # case-insensitive fallback
    lower = {k.lower(): v for k, v in row.items()}
    for n in names:
        v = lower.get(n.lower())
        if v not in (None, ""):
            return v
    return None


def parse_stations(text: str) -> list[dict]:
    """Parse ``show station``. Rows are grouped per interface/SSID section."""
    lines = text.splitlines()
    out: list[dict] = []
    ifname = ssid = None
    i = 0
    while i < len(lines):
        line = lines[i]
        m = re.match(r"\s*Ifname=([^,]+),.*?SSID=(.*?):?\s*$", line)
        if m:
            ifname = m.group(1).strip().lower()
            ssid = m.group(2).strip().rstrip(":").strip('"')
            i += 1
            continue
        if line.strip().startswith("Mac Addr") and i + 1 < len(lines) and lines[i + 1].strip().startswith("-"):
            for row in parse_table(lines, i):
                mac = norm_mac(_get(row, "Mac Addr", "MAC Addr", "Mac"))
                if not mac:
                    continue
                rssi, snr = parse_pow_snr(_get(row, "Pow(SNR)", "Pow") or "")
                chan = _get(row, "Chan")
                out.append({
                    "mac": mac,
                    "ip": _get(row, "IP Addr", "IP Address"),
                    "ifname": ifname,
                    "ssid": ssid,
                    "channel": int(chan) if chan and chan.isdigit() else None,
                    "tx_rate": _rate(_get(row, "Tx Rate")),
                    "rx_rate": _rate(_get(row, "Rx Rate")),
                    "rssi": rssi,
                    "snr": snr,
                    "auth_mode": _get(row, "A-Mode"),
                    "cipher": _get(row, "Cipher"),
                    "assoc_time": _get(row, "A-Time"),
                    "vlan": _get(row, "VLAN"),
                    "authenticated": (_get(row, "Auth") or "").lower() == "yes",
                    "upid": _get(row, "UPID"),
                    "phymode": _get(row, "Phymode"),
                    "width": _get(row, "Chan-width"),
                    "state": _get(row, "Station-State"),
                    "band": "2.4" if (ifname or "").startswith("wifi0") else "5",
                })
            # skip table
            i += 2
            while i < len(lines) and lines[i].strip():
                i += 1
            continue
        i += 1
    return out


def _radio_band(ifname: str, channel: int | None) -> str | None:
    if ifname.startswith("wifi0"):
        return "2.4"
    if ifname.startswith("wifi1"):
        return "5"
    if channel is None:
        return None
    return "2.4" if channel <= 14 else "5"


def parse_hive_neighbors(text: str) -> list[dict]:
    lines = text.splitlines()
    idx = find_header(lines, "Mac Addr")
    if idx is None:
        return []
    out = []
    for row in parse_table(lines, idx):
        mac = norm_mac(_get(row, "Mac Addr"))
        if not mac:
            continue
        rssi, snr = parse_pow_snr(_get(row, "Pow(SNR)") or "")
        chan = _get(row, "Chan")
        channel = int(chan) if chan and chan.isdigit() else None
        ifname = (_get(row, "Ifname") or "").lower()
        out.append({
            "mac": mac,
            "ifname": ifname,
            "band": _radio_band(ifname, channel),
            "channel": channel,
            "tx_rate": _rate(_get(row, "Tx Rate")),
            "rx_rate": _rate(_get(row, "Rx Rate")),
            "rssi": rssi,
            "snr": snr,
            "auth_mode": _get(row, "A-Mode"),
            "cipher": _get(row, "Cipher"),
            "conn_time": _get(row, "Conn-Time"),
            "state": _get(row, "Hstate"),
            "phymode": _get(row, "Phymode"),
            "width": _get(row, "Chan-width"),
            "hive": _get(row, "Hive"),
        })
    return out


def parse_amrp_neighbors(text: str) -> list[dict]:
    out = []
    ifname = None
    for line in text.splitlines():
        m = re.match(r"^(\S+):\s*$", line)
        if m:
            ifname = m.group(1).lower()
            continue
        m = re.match(r"^\s+([0-9a-fA-F]{4}:[0-9a-fA-F]{4}:[0-9a-fA-F]{4})\s+(\S+)(.*)$", line)
        if m and ifname:
            out.append({
                "ifname": ifname,
                "mac": norm_mac(m.group(1)),
                "ip": m.group(2) if re.match(r"\d+\.\d+\.\d+\.\d+", m.group(2)) else None,
                "info": m.group(3).strip(),
                "wireless": ifname.startswith("wifi"),
            })
    return out


def parse_amrp(text: str) -> dict:
    hive = None
    m = re.search(r"Hive\(([^)]*)\)", text)
    if m:
        hive = m.group(1)
    portal_raw = None
    m = re.search(r"Portal:\s*(.+)", text)
    if m:
        portal_raw = m.group(1).strip()
    # LAN portal:  "Portal: self(eth0)"
    # mesh point:  "Portal: 192.168.1.10(0019:7733:4400) ifp 0019:7733:4400"
    is_portal = bool(portal_raw and portal_raw.lower().startswith("self"))
    portal_mac = portal_ip = portal_if = None
    if portal_raw:
        mm = re.search(r"([0-9a-fA-F]{4}:[0-9a-fA-F]{4}:[0-9a-fA-F]{4})", portal_raw)
        if mm:
            portal_mac = norm_mac(mm.group(1))
        mip = re.match(r"(\d+\.\d+\.\d+\.\d+)", portal_raw)
        if mip:
            portal_ip = mip.group(1)
        mi = re.match(r"self\(([^)]+)\)", portal_raw, re.I)
        if mi:
            portal_if = mi.group(1).lower()
    return {
        "hive": hive,
        "portal_raw": portal_raw,
        "is_portal": is_portal,
        "portal_mac": portal_mac,
        "portal_ip": portal_ip,
        "portal_interface": portal_if,
        # another AP is our portal: we reach the LAN through it (normally via mesh;
        # the controller corrects this when only wired AMRP neighbours exist)
        "uplink_wireless": bool(portal_raw) and not is_portal,
    }


def parse_cpu(text: str) -> float | None:
    m = re.search(r"CPU total utilization:\s*([\d.]+)%", text)
    return float(m.group(1)) if m else None


def parse_memory(text: str) -> dict:
    d = _colon_pairs(text)
    total = _num(d.get("Total Memory"), int)
    free = _num(d.get("Free Memory"), int)
    used = _num(d.get("Used Memory"), int)
    pct = round(used / total * 100, 1) if total and used is not None else None
    return {"total_kb": total, "free_kb": free, "used_kb": used, "used_pct": pct}


def parse_temperature(text: str) -> int | None:
    m = re.search(r"Current temperature:\s*(-?\d+)", text)
    return int(m.group(1)) if m else None


def parse_channel_list(text: str) -> list[dict]:
    out = []
    for m in re.finditer(r"Channel\s+(\d+):\s+(\d+)\s+MHz\s+(\S+)((?:\s+(?:20|40[UL]?|80|160))*)", text):
        widths = m.group(4).split()
        out.append({
            "channel": int(m.group(1)),
            "frequency": int(m.group(2)),
            "phymode": m.group(3),
            "widths": sorted({int(re.sub(r"[UL]", "", w)) for w in widths}),
        })
    out.sort(key=lambda c: c["channel"])
    return out


def parse_led(text: str) -> dict:
    m = re.search(r"Brightness configuration:\s*(\S+)", text)
    leds = []
    for line in text.splitlines():
        mm = re.match(r"^\s*\d+\s+(\S+)\s+(\S+)\s+(.+?)\s*$", line)
        if mm:
            leds.append({"name": mm.group(1), "color": mm.group(2), "blinking": mm.group(3)})
    return {"brightness": m.group(1) if m else None, "leds": leds}


def parse_running_config(text: str) -> list[str]:
    lines = []
    for line in text.splitlines():
        s = line.strip()
        if not s or s.endswith("#") and " " not in s:
            continue
        lines.append(re.sub(r"\s+$", "", s))
    return lines


def tokenize(line: str) -> list[str]:
    try:
        return shlex.split(line, posix=True)
    except ValueError:
        return line.split()
