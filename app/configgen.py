"""Desired state -> HiveOS CLI configuration, and running-config diffing.

The generator produces configuration lines in the exact canonical form that
HiveOS prints in ``show running-config``. The diff engine compares those lines
with the running configuration of a device and builds an ordered command plan:

1. unbind SSIDs that disappear (or all SSIDs of a radio whose mode changes)
2. remove/reset single settings that are no longer wanted
3. add / change lines (in dependency order)
4. delete objects that are no longer referenced (ssid, security-object, ...)
"""
from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass, field

from .models import Device, LedConfig, PortConfig, RadioBand, Site, WifiNetwork
from .ssh import quote_arg

RP24 = "hc-ng"
RP5 = "hc-ac"

_Q = r'(?:"[^"]*"|\S+)'   # possibly quoted CLI token


def so_name(w: WifiNetwork) -> str:
    return f"hc-{w.id}"[:32]


def up_name(vlan: int) -> str:
    return f"hc-vlan{vlan}"


# ----------------------------------------------------------------- effective
@dataclass
class Effective:
    band24: RadioBand
    band5: RadioBand
    led: LedConfig
    eth1: PortConfig
    wifi0_mode: str               # access | dual
    wifi1_mode: str               # access | dual | backhaul
    networks: list[WifiNetwork]


def _merge_band(base: RadioBand, ov) -> RadioBand:
    data = base.model_dump()
    for k in ("enabled", "channel", "power", "width"):
        v = getattr(ov, k, None)
        if v is not None:
            data[k] = v
    return RadioBand(**data)


def effective(site: Site, device: Device) -> Effective:
    o = device.overrides
    band24 = _merge_band(site.radio.band24, o.band24)
    band5 = _merge_band(site.radio.band5, o.band5)
    if o.wifi1_mode:
        mode = o.wifi1_mode
    else:
        mode = {"lan": "access", "auto": "dual", "mesh": "backhaul"}[site.hive.backhaul]
    if o.wifi0_mode:
        mode24 = o.wifi0_mode
    else:
        mode24 = "dual" if site.hive.mesh_24ghz and site.hive.backhaul != "lan" else "access"
    nets = [w for w in site.wifi if w.enabled]
    if o.networks is not None:
        allowed = set(o.networks)
        nets = [w for w in nets if w.id in allowed]
    return Effective(
        band24=band24,
        band5=band5,
        led=o.led or site.defaults.led,
        eth1=o.eth1 or site.defaults.eth1,
        wifi0_mode=mode24,
        wifi1_mode=mode,
        networks=nets,
    )


# ----------------------------------------------------------------- generator
def _allowed_vlan_lines(iface: str, spec: str) -> list[str]:
    spec = (spec or "all").strip().lower()
    if spec in ("all", "auto"):
        return [f"interface {iface} allowed-vlan {spec}"] if spec == "auto" else []
    out = []
    for part in spec.split(","):
        nums = [int(x) for x in re.findall(r"\d+", part)]
        if len(nums) == 1:
            out.append(f"interface {iface} allowed-vlan {nums[0]}")
        elif len(nums) == 2:
            a, b = sorted(nums)
            out.append(f"interface {iface} allowed-vlan {a} - {b}")
    return out


def generate(site: Site, device: Device, extra_lines: list[str] | None = None) -> list[str]:
    eff = effective(site, device)
    lines: list[str] = []
    steering = site.radio.band_steering

    # -- radio profiles
    lines += [f"radio profile {RP24}", f"radio profile {RP24} phymode 11ng"]
    if steering:
        lines += [f"radio profile {RP24} band-steering enable",
                  f"radio profile {RP24} band-steering mode prefer-5g"]
    if eff.wifi0_mode == "dual" and not site.hive.mesh_failover:
        lines.append(f"no radio profile {RP24} backhaul failover")
    lines += [f"radio profile {RP5}", f"radio profile {RP5} phymode 11ac"]
    if eff.band5.width != 20:
        lines.append(f"radio profile {RP5} channel-width {eff.band5.width}")
    if eff.wifi1_mode == "dual" and not site.hive.mesh_failover:
        lines.append(f"no radio profile {RP5} backhaul failover")

    # -- networks that are actually broadcast on this device
    bind24 = [w for w in eff.networks if w.bands in ("both", "2.4") and eff.band24.enabled]
    bind5 = [w for w in eff.networks if w.bands in ("both", "5") and eff.band5.enabled
             and eff.wifi1_mode != "backhaul"]
    used = [w for w in eff.networks if w in bind24 or w in bind5]

    # -- user profiles (one per VLAN)
    vlans = sorted({w.vlan for w in used if w.vlan} |
                   ({eff.eth1.vlan} if eff.eth1.mode == "access" and eff.eth1.vlan else set()))
    for v in vlans:
        lines.append(f"user-profile {up_name(v)} qos-policy def-user-qos vlan-id {v} attribute {v}")

    # -- security objects
    for w in used:
        so = so_name(w)
        lines.append(f"security-object {so}")
        key = quote_arg(w.passphrase or "")
        if w.security == "wpa2":
            lines.append(f"security-object {so} security protocol-suite wpa2-aes-psk ascii-key {key}")
        elif w.security == "wpa3":
            lines.append(f"security-object {so} security protocol-suite wpa3-sae ascii-key {key}")
        elif w.security == "wpa2wpa3":
            lines.append(f"security-object {so} security protocol-suite wpa3-sae ascii-key {key}")
            lines.append(f"security-object {so} security protocol-suite wpa3-sae transition-mode-enable")
        if w.vlan:
            lines.append(f"security-object {so} default-user-profile-attr {w.vlan}")

    # -- SSIDs
    for w in used:
        q = quote_arg(w.ssid)
        lines.append(f"ssid {q}")
        lines.append(f"ssid {q} security-object {so_name(w)}")
        if w.hidden:
            lines.append(f"ssid {q} hide-ssid")
        if w.max_clients and w.max_clients != 100:
            lines.append(f"ssid {q} max-client {w.max_clients}")
        if w.client_isolation:
            lines.append(f"no ssid {q} inter-station-traffic")

    # -- hive
    h = site.hive
    lines += [f"hive {h.name}", f"hive {h.name} password {h.password}"]

    # -- interfaces
    e1 = eff.eth1
    if e1.mode == "access":
        if e1.vlan:
            lines.append(f"interface eth1 mode bridge-access user-profile-attribute {e1.vlan}")
        else:
            lines.append("interface eth1 mode bridge-access")
        # Without MAC learning HiveOS forwards nothing from wired devices on a bridge port.
        lines.append("interface eth1 mac-learning enable")
    elif e1.mode == "trunk":
        lines.append("interface eth1 mode bridge-802.1q")
        lines.append("interface eth1 mac-learning enable")
        if e1.vlan and e1.vlan != 1:
            lines.append(f"interface eth1 native-vlan {e1.vlan}")
        lines += _allowed_vlan_lines("eth1", e1.allowed_vlans)
    elif e1.mode == "disabled":
        lines.append("interface eth1 shutdown")

    if eff.wifi0_mode != "access":      # HiveOS default: wifi0 access, wifi1 dual
        lines.append(f"interface wifi0 mode {eff.wifi0_mode}")
    lines.append(f"interface wifi0 radio profile {RP24}")
    if eff.band24.channel != "auto":
        lines.append(f"interface wifi0 radio channel {eff.band24.channel}")
    if eff.band24.power != "auto":
        lines.append(f"interface wifi0 radio power {eff.band24.power}")
    if eff.wifi1_mode != "dual":
        lines.append(f"interface wifi1 mode {eff.wifi1_mode}")
    lines.append(f"interface wifi1 radio profile {RP5}")
    if eff.band5.channel != "auto":
        lines.append(f"interface wifi1 radio channel {eff.band5.channel}")
    if eff.band5.power != "auto":
        lines.append(f"interface wifi1 radio power {eff.band5.power}")
    lines.append(f"interface mgt0 hive {h.name}")
    for w in bind24:
        lines.append(f"interface wifi0 ssid {quote_arg(w.ssid)}")
    for w in bind5:
        lines.append(f"interface wifi1 ssid {quote_arg(w.ssid)}")

    # -- system
    led = eff.led.mode
    if led == "off":
        lines.append("system led brightness off")
    lines.append("no system led power-saving-mode" if led == "on" else "system led power-saving-mode")
    lines.append(f"hostname {device.hostname}")
    lines.append("console page 0")
    if site.disable_cloud:
        lines.append("no capwap client enable")
    lines.append("config rollback enable")

    if extra_lines is None:
        extra_lines = list(site.extra_cli) + list(device.overrides.extra_cli)
    for extra in extra_lines:
        extra = extra.strip()
        if extra and not extra.startswith("#"):
            lines.append(extra)

    # de-duplicate while keeping order
    seen: set[str] = set()
    out = []
    for ln in lines:
        if ln not in seen:
            seen.add(ln)
            out.append(ln)
    return out


# ----------------------------------------------------------------- secrets
_SECRET_RES = [
    re.compile(r'^(security-object \S+ security protocol-suite \S+ (?:ascii-key|hex-key) )("[^"]*"|\S+)(.*)$'),
    re.compile(r'^(hive \S+ password )(\S+)(.*)$'),
    re.compile(r'^(admin \S+ \S+ password )(\S+)(.*)$'),
]


def mask(line: str) -> str:
    for rx in _SECRET_RES:
        m = rx.match(line)
        if m:
            return f"{m.group(1)}***{m.group(3)}".rstrip()
    return line


def has_secret(line: str) -> bool:
    return any(rx.match(line) for rx in _SECRET_RES)


def secret_hash(line: str) -> str:
    return hashlib.sha256(line.encode()).hexdigest()[:24]


# ----------------------------------------------------------------- managed / keys
_MANAGED = (
    "ssid ", "security-object ", "user-profile ", "radio profile hc-", "hive ",
    "interface mgt0 hive", "interface wifi0 ", "interface wifi1 ", "interface eth1 ",
    "hostname ", "system led ", "capwap client enable", "config rollback enable", "console page",
)


def strip_no(line: str) -> str:
    return line[3:] if line.startswith("no ") else line


def is_managed(line: str) -> bool:
    base = strip_no(line)
    if base.startswith("radio profile radio_"):
        return False
    return base.startswith(_MANAGED)


_SINGLE = [re.compile(p) for p in (
    rf"^(ssid {_Q} (?:security-object|max-client|dtim-period|client-age-out|frag-threshold|rts-threshold)) .+$",
    r"^(security-object \S+ security protocol-suite) (?!wpa3-sae (?:transition-mode-enable|anti-clogging|group)).+$",
    r"^(security-object \S+ default-user-profile-attr) .+$",
    r"^(user-profile \S+) .+$",
    r"^(interface wifi\d radio (?:channel|power|profile)) .+$",
    r"^(interface (?:wifi|eth)\d mode) .+$",
    r"^(interface eth\d native-vlan) .+$",
    r"^(interface mgt0 hive) .+$",
    r"^(hostname) .+$",
    r"^(system led brightness) .+$",
    r"^(console page) .+$",
    r"^(radio profile \S+ (?:phymode|channel-width|band-steering mode)) .+$",
    r"^(hive \S+ password) .+$",
)]


def line_key(line: str) -> str:
    base = strip_no(line)
    for rx in _SINGLE:
        m = rx.match(base)
        if m:
            return m.group(1)
    return base


_NEGATE = [
    (re.compile(r"^(interface wifi\d radio power) .+$"), r"\1 auto"),
    (re.compile(r"^(interface (?:wifi|eth)\d (?:radio channel|radio profile|mode|native-vlan)) .+$"), r"no \1"),
    (re.compile(r"^(interface mgt0 hive) .+$"), r"no \1"),
    (re.compile(r"^hostname .+$"), "no hostname"),
    (re.compile(r"^(system led brightness) .+$"), r"no \1"),
    (re.compile(r"^(console page) .+$"), r"no \1"),
    (re.compile(r"^(user-profile \S+) .+$"), r"no \1"),
    (re.compile(rf"^(ssid {_Q} (?:max-client|dtim-period|client-age-out|frag-threshold|rts-threshold)) .+$"), r"no \1"),
    (re.compile(r"^(security-object \S+ default-user-profile-attr) .+$"), r"no \1"),
    (re.compile(r"^(security-object \S+ security protocol-suite) (?!wpa3-sae (?:transition-mode-enable|anti-clogging|group)).+$"), r"\1 open"),
    (re.compile(r"^(radio profile \S+ (?:channel-width|phymode|band-steering mode)) .+$"), r"no \1"),
    (re.compile(r"^(hive \S+ password) .+$"), r"no \1"),
]


def negate(line: str) -> str:
    if line.startswith("no "):
        return line[3:]
    for rx, repl in _NEGATE:
        if rx.match(line):
            return rx.sub(repl, line)
    return "no " + line


_OBJECT_RES = [
    ("ssid", re.compile(rf"^ssid ({_Q})$")),
    ("security-object", re.compile(r"^security-object (\S+)$")),
    ("radio profile", re.compile(r"^radio profile (\S+)$")),
    ("hive", re.compile(r"^hive (\S+)$")),
]
_OBJECT_ORDER = {"ssid": 0, "security-object": 1, "user-profile": 2, "radio profile": 3, "hive": 4}


def object_of(line: str) -> tuple[str, str] | None:
    """Return (kind, name) if the line defines an object itself."""
    for kind, rx in _OBJECT_RES:
        m = rx.match(line)
        if m:
            return kind, m.group(1)
    m = re.match(r"^user-profile (\S+)( .*)?$", line)
    if m:
        return "user-profile", m.group(1)
    return None


def belongs_to(line: str, kind: str, name: str) -> bool:
    base = strip_no(line)
    return base == f"{kind} {name}" or base.startswith(f"{kind} {name} ")


# ----------------------------------------------------------------- plan
@dataclass
class PlanStep:
    command: str            # the command to send (with plaintext secrets)
    display: str            # masked command for UI/logs
    phase: str              # unbind | reset | set | delete
    line: str | None = None  # desired line this step realises (for set)


@dataclass
class Plan:
    steps: list[PlanStep] = field(default_factory=list)
    desired: list[str] = field(default_factory=list)
    running: list[str] = field(default_factory=list)
    unmanaged: list[str] = field(default_factory=list)

    @property
    def empty(self) -> bool:
        return not self.steps

    def as_dict(self) -> dict:
        return {
            "steps": [{"command": s.display, "phase": s.phase} for s in self.steps],
            "desired": [mask(x) for x in self.desired],
            "running": self.running,
            "unmanaged": self.unmanaged,
            "in_sync": self.empty,
        }


def build_plan(desired: list[str], running: list[str], applied_secrets: dict[str, str] | None = None,
               invisible: list[str] | None = None) -> Plan:
    applied_secrets = applied_secrets or {}
    invisible_set = set(invisible or [])
    plan = Plan(desired=list(desired), running=list(running))

    run_managed = [r for r in running if is_managed(r)]
    plan.unmanaged = [r for r in running if not is_managed(r)]
    run_masked = {mask(r) for r in run_managed}
    run_keys = {line_key(mask(r)) for r in run_managed}
    des_masked = {mask(d): d for d in desired}
    des_keys = {line_key(mask(d)) for d in desired}

    def present(d: str) -> bool:
        m = mask(d)
        if m in run_masked:
            if has_secret(d):
                return applied_secrets.get(m) == secret_hash(d)
            return True
        # invisible (default) lines count as present unless a conflicting
        # running line with the same key exists
        if m in invisible_set and line_key(m) not in run_keys:
            return True
        return False

    # radios whose mode changes -> all SSIDs must be unbound first
    mode_change: set[str] = set()
    for iface in ("wifi0", "wifi1"):
        k = f"interface {iface} mode"
        r = next((x for x in run_managed if line_key(x) == k), None)
        d = next((x for x in desired if line_key(x) == k), None)
        if (r or None) != (d or None):
            mode_change.add(iface)

    # objects that will be deleted
    removed_objects: list[tuple[str, str]] = []
    for r in run_managed:
        obj = object_of(r)
        if obj and obj[0] != "user-profile" and mask(r) not in des_masked:
            removed_objects.append(obj)
        elif obj and obj[0] == "user-profile" and line_key(r) not in des_keys:
            removed_objects.append(obj)

    unbind: list[PlanStep] = []
    reset: list[PlanStep] = []
    for r in run_managed:
        m = mask(r)
        bm = re.match(r"^interface (wifi\d) ssid (.+)$", r)
        if bm:
            if bm.group(1) in mode_change or m not in des_masked:
                unbind.append(PlanStep(f"no {r}", f"no {m}", "unbind"))
            continue
        if object_of(r):
            continue  # handled as object delete
        if m in des_masked or line_key(m) in des_keys:
            continue  # unchanged or overridden by a desired line
        # sub-line of an object that is deleted anyway?
        if any(belongs_to(r, k, n) for k, n in removed_objects):
            continue
        cmd = negate(r)
        reset.append(PlanStep(cmd, mask(cmd), "reset"))

    sets: list[PlanStep] = []
    for d in desired:
        bm = re.match(r"^interface (wifi\d) ssid (.+)$", d)
        force = bool(bm and bm.group(1) in mode_change)
        if force or not present(d):
            sets.append(PlanStep(d, mask(d), "set", line=d))

    deletes: list[PlanStep] = []
    for kind, name in sorted(removed_objects, key=lambda o: _OBJECT_ORDER.get(o[0], 9)):
        cmd = f"no {kind} {name}"
        deletes.append(PlanStep(cmd, cmd, "delete"))

    # MAC learning only exists on bridge ports: switch it off before the port
    # mode is reset to backhaul, otherwise HiveOS rejects the command.
    reset.sort(key=lambda st: 0 if re.match(r"^no interface eth\d mac-learning", st.command) else 1)

    plan.steps = unbind + reset + sets + deletes
    return plan


def summarize(plan: Plan) -> list[str]:
    """Human readable summary (German) of what a plan changes."""
    out = []
    for s in plan.steps:
        c = s.display
        if s.phase == "unbind":
            out.append(f"SSID von Funkmodul lösen: {c[3:]}")
        elif s.phase == "delete":
            out.append(f"Entfernen: {c[3:]}")
        elif s.phase == "reset":
            out.append(f"Zurücksetzen: {c}")
        else:
            out.append(f"Setzen: {c}")
    return out
