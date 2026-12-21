"""Data model of the controller (desired state)."""
from __future__ import annotations

import re
import secrets
import string
import time
from typing import Literal, Optional, Union

from pydantic import BaseModel, Field, field_validator, model_validator

# Characters HiveOS accepts safely inside a (quoted) CLI argument.
_SAFE_TEXT = re.compile(r'^[A-Za-z0-9 _\-.,:;@+!#$%&()*\[\]{}=/<>~^|\']+$')
_HOSTNAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9\-_.]{0,31}$")
_IDENT = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_\-]{0,31}$")


def new_id(prefix: str = "") -> str:
    return prefix + secrets.token_hex(3)


def gen_password(length: int = 16) -> str:
    alphabet = string.ascii_letters + string.digits
    return "".join(secrets.choice(alphabet) for _ in range(length))


def check_cli_text(value: str, what: str, min_len: int = 1, max_len: int = 63,
                   allow_space: bool = True) -> str:
    if value is None:
        raise ValueError(f"{what} fehlt")
    if not (min_len <= len(value) <= max_len):
        raise ValueError(f"{what} muss {min_len}–{max_len} Zeichen lang sein")
    if not _SAFE_TEXT.match(value):
        raise ValueError(f"{what} enthält nicht erlaubte Zeichen (erlaubt: Buchstaben a–z, Ziffern, "
                         "Leerzeichen und einfache Sonderzeichen; nicht: ? \" \\ Umlaute)")
    if not allow_space and " " in value:
        raise ValueError(f"{what} darf keine Leerzeichen enthalten")
    if value != value.strip():
        raise ValueError(f"{what} darf nicht mit Leerzeichen beginnen oder enden")
    return value


_TRANSLIT = str.maketrans({"ä": "ae", "ö": "oe", "ü": "ue", "Ä": "Ae", "Ö": "Oe", "Ü": "Ue", "ß": "ss"})


def hostname_from_name(name: str) -> str:
    import unicodedata
    h = unicodedata.normalize("NFKD", name.strip().translate(_TRANSLIT)).encode("ascii", "ignore").decode()
    h = re.sub(r"[^A-Za-z0-9\-_.]", "-", h)
    h = re.sub(r"-{2,}", "-", h).strip("-")
    if not h or not h[0].isalnum():
        h = "AP-" + h
    return h[:32]


# --------------------------------------------------------------------- pieces
class HiveSettings(BaseModel):
    name: str = "hive-1"
    password: str = Field(default_factory=lambda: gen_password(16))
    backhaul: Literal["lan", "auto", "mesh"] = "auto"
    mesh_failover: bool = True
    mesh_24ghz: bool = True               # wifi0 as additional mesh backhaul (dual mode)

    @field_validator("name")
    @classmethod
    def _name(cls, v: str) -> str:
        if not _IDENT.match(v or ""):
            raise ValueError("Hive-Name: 1–32 Zeichen, nur Buchstaben, Ziffern, - und _")
        if v.lower() == "hive0":
            raise ValueError("Der Standard-Hive 'hive0' kann nicht konfiguriert werden – bitte anderen Namen wählen")
        return v

    @field_validator("password")
    @classmethod
    def _pw(cls, v: str) -> str:
        return check_cli_text(v, "Hive-Passwort", 8, 63, allow_space=False)


ChannelValue = Union[int, Literal["auto"]]


class RadioBand(BaseModel):
    enabled: bool = True
    channel: ChannelValue = "auto"
    power: Union[int, Literal["auto"]] = "auto"
    width: int = 20

    @field_validator("power")
    @classmethod
    def _power(cls, v):
        if v != "auto" and not (1 <= int(v) <= 20):
            raise ValueError("Sendeleistung: 1–20 dBm oder auto")
        return v


class RadioSettings(BaseModel):
    band24: RadioBand = Field(default_factory=lambda: RadioBand(width=20))
    band5: RadioBand = Field(default_factory=lambda: RadioBand(width=40))
    band_steering: bool = False

    @model_validator(mode="after")
    def _widths(self):
        if self.band24.width != 20:
            raise ValueError("2,4 GHz unterstützt nur 20 MHz Kanalbreite (40 MHz stört Nachbarnetze)")
        if self.band5.width not in (20, 40, 80):
            raise ValueError("5 GHz Kanalbreite: 20, 40 oder 80 MHz")
        return self


class RadioOverride(BaseModel):
    enabled: Optional[bool] = None
    channel: Optional[ChannelValue] = None
    power: Optional[Union[int, Literal["auto"]]] = None
    width: Optional[int] = None


class PortConfig(BaseModel):
    mode: Literal["uplink", "access", "trunk", "disabled"] = "access"
    vlan: Optional[int] = None            # access VLAN or trunk native VLAN
    allowed_vlans: str = "all"            # trunk: "all" or "10,20-30"

    @field_validator("vlan")
    @classmethod
    def _vlan(cls, v):
        if v is not None and not (1 <= v <= 4094):
            raise ValueError("VLAN: 1–4094")
        return v

    @field_validator("allowed_vlans")
    @classmethod
    def _allowed(cls, v: str):
        v = (v or "all").strip().lower()
        if v in ("all", "auto"):
            return v
        for part in v.split(","):
            part = part.strip()
            if not re.match(r"^\d{1,4}(\s*-\s*\d{1,4})?$", part):
                raise ValueError("Erlaubte VLANs: 'all' oder Liste wie 10,20-30")
            nums = [int(x) for x in re.findall(r"\d+", part)]
            if any(not (1 <= n <= 4094) for n in nums):
                raise ValueError("VLAN: 1–4094")
        return v


class LedConfig(BaseModel):
    mode: Literal["on", "eco", "off"] = "on"


class WifiNetwork(BaseModel):
    id: str = Field(default_factory=lambda: new_id("w"))
    ssid: str
    enabled: bool = True
    security: Literal["wpa2", "wpa3", "wpa2wpa3", "open"] = "wpa2"
    passphrase: Optional[str] = None
    vlan: Optional[int] = None
    bands: Literal["both", "2.4", "5"] = "both"
    hidden: bool = False
    client_isolation: bool = False
    max_clients: Optional[int] = None

    @field_validator("ssid")
    @classmethod
    def _ssid(cls, v: str) -> str:
        return check_cli_text(v, "SSID", 1, 32)

    @field_validator("vlan")
    @classmethod
    def _vlan(cls, v):
        if v is not None and not (1 <= v <= 4094):
            raise ValueError("VLAN: 1–4094")
        return v

    @field_validator("max_clients")
    @classmethod
    def _maxc(cls, v):
        if v is not None and not (1 <= v <= 255):
            raise ValueError("Max. Clients: 1–255")
        return v

    @model_validator(mode="after")
    def _psk(self):
        if self.security != "open":
            if not self.passphrase:
                raise ValueError("Für verschlüsselte Netze ist ein Passwort nötig")
            check_cli_text(self.passphrase, "WLAN-Passwort", 8, 63)
        return self


class DeviceDefaults(BaseModel):
    led: LedConfig = Field(default_factory=LedConfig)
    eth1: PortConfig = Field(default_factory=PortConfig)


class ChannelTuning(BaseModel):
    """Result of the common channel measurement (see tuning.py)."""
    at: float
    devices: list[str]                    # the APs that took part
    band24: Optional[int] = None
    band5: Optional[int] = None


class Site(BaseModel):
    id: str = Field(default_factory=lambda: new_id("s"))
    name: str
    description: str = ""
    device_username: str = "admin"
    device_password: str = Field(default_factory=lambda: gen_password(14))
    hive: HiveSettings = Field(default_factory=HiveSettings)
    radio: RadioSettings = Field(default_factory=RadioSettings)
    wifi: list[WifiNetwork] = Field(default_factory=list)
    defaults: DeviceDefaults = Field(default_factory=DeviceDefaults)
    disable_cloud: bool = False
    extra_cli: list[str] = Field(default_factory=list)
    tuned: Optional[ChannelTuning] = None
    created_at: float = Field(default_factory=time.time)

    @field_validator("name")
    @classmethod
    def _name(cls, v: str) -> str:
        v = (v or "").strip()
        if not v or len(v) > 64:
            raise ValueError("Name: 1–64 Zeichen")
        return v

    @field_validator("device_password")
    @classmethod
    def _devpw(cls, v: str) -> str:
        return check_cli_text(v, "Geräte-Passwort", 8, 32, allow_space=False)


class DeviceOverrides(BaseModel):
    band24: RadioOverride = Field(default_factory=RadioOverride)
    band5: RadioOverride = Field(default_factory=RadioOverride)
    led: Optional[LedConfig] = None
    eth1: Optional[PortConfig] = None
    wifi0_mode: Optional[Literal["access", "dual"]] = None
    wifi1_mode: Optional[Literal["access", "dual", "backhaul"]] = None
    networks: Optional[list[str]] = None   # None = all networks of the site
    device_password: Optional[str] = None  # overrides the system-wide SSH password
    extra_cli: list[str] = Field(default_factory=list)


    @field_validator("device_password")
    @classmethod
    def _devpw(cls, v):
        if v in (None, ""):
            return None
        return check_cli_text(v, "Geräte-Passwort", 8, 32, allow_space=False)


class ApplyInfo(BaseModel):
    at: Optional[float] = None
    ok: Optional[bool] = None
    message: Optional[str] = None
    commands: int = 0
    errors: list[dict] = Field(default_factory=list)


class Device(BaseModel):
    id: str = Field(default_factory=lambda: new_id("d"))
    site_id: str
    name: str
    mac: Optional[str] = None          # hardware binding (None = placeholder slot)
    serial: Optional[str] = None
    model: Optional[str] = None
    firmware: Optional[str] = None
    ip: Optional[str] = None
    username: str = "admin"
    password: Optional[str] = None     # credentials currently valid on the device
    host_key: Optional[str] = None
    overrides: DeviceOverrides = Field(default_factory=DeviceOverrides)
    adopted_at: Optional[float] = None
    applied_secrets: dict[str, str] = Field(default_factory=dict)
    invisible: list[str] = Field(default_factory=list)
    last_apply: ApplyInfo = Field(default_factory=ApplyInfo)
    config_dirty: bool = True

    @field_validator("name")
    @classmethod
    def _name(cls, v: str) -> str:
        v = (v or "").strip()
        if not v or len(v) > 64:
            raise ValueError("Gerätename: 1–64 Zeichen")
        return v

    @property
    def hostname(self) -> str:
        return hostname_from_name(self.name)


class Credential(BaseModel):
    username: str
    password: str


class Settings(BaseModel):
    scan_networks: list[str] = Field(default_factory=list)   # empty = auto
    scan_interval: int = 300
    poll_interval: int = 10
    auto_apply: bool = True
    default_credentials: list[Credential] = Field(
        default_factory=lambda: [Credential(username="admin", password="aerohive")])
    rollback_minutes: int = 3


class AdminUser(BaseModel):
    username: str
    password_hash: str


STATE_VERSION = 2


def migrate_eth1_default(defaults) -> bool:
    """Version 1 → 2: the system-wide ETH1 default is Access instead of Uplink.

    Works on the raw dict (state.json / YAML export) before validation. Only the
    system default is touched; an explicit per-device override stays as it is.
    Returns True if something was changed.
    """
    if not isinstance(defaults, dict):
        return False
    eth1 = defaults.get("eth1")
    if not isinstance(eth1, dict) or eth1.get("mode", "uplink") == "uplink":
        defaults["eth1"] = {**(eth1 if isinstance(eth1, dict) else {}), "mode": "access"}
        return True
    return False


class State(BaseModel):
    version: int = STATE_VERSION
    admin: Optional[AdminUser] = None
    settings: Settings = Field(default_factory=Settings)
    sites: list[Site] = Field(default_factory=list)
    devices: list[Device] = Field(default_factory=list)
    current_site: Optional[str] = None

    @model_validator(mode="before")
    @classmethod
    def _migrate(cls, data):
        for site in (data.get("sites") or []) if isinstance(data, dict) else []:
            if isinstance(site, dict) and isinstance(site.get("hive"), dict):
                site["hive"].setdefault("mesh_24ghz", False)      # before 1.2.0: running sites stay as they are
        if isinstance(data, dict) and int(data.get("version") or 1) < 2:
            for site in data.get("sites") or []:
                if isinstance(site, dict):
                    site.setdefault("defaults", {})
                    migrate_eth1_default(site["defaults"])
            data["version"] = 2
        return data
