"""Export / import of a system (site) as YAML."""
from __future__ import annotations

import datetime as dt

import yaml

from .models import (Device, DeviceDefaults, DeviceOverrides, HiveSettings, RadioSettings, Site,
                     WifiNetwork, gen_password, migrate_eth1_default)

FORMAT = "hivecontrol/system"
VERSION = 2


def _clean(d):
    """Drop None values and empty dicts/lists (recursively)."""
    if isinstance(d, dict):
        out = {}
        for k, v in d.items():
            v = _clean(v)
            if v is None or v == {} or v == []:
                continue
            out[k] = v
        return out
    if isinstance(d, list):
        return [_clean(x) for x in d]
    return d


def export_site(site: Site, devices: list[Device], include_secrets: bool = True) -> str:
    ssid_by_id = {w.id: w.ssid for w in site.wifi}
    wifi = []
    for w in site.wifi:
        item = {
            "ssid": w.ssid,
            "enabled": w.enabled,
            "security": w.security,
            "passphrase": w.passphrase if include_secrets else None,
            "vlan": w.vlan,
            "bands": w.bands,
            "hidden": w.hidden,
            "client_isolation": w.client_isolation,
            "max_clients": w.max_clients,
        }
        wifi.append({k: v for k, v in item.items() if v is not None})
    devs = []
    for d in devices:
        ov = d.overrides.model_dump(exclude_none=True)
        if d.overrides.networks is not None:
            ov["networks"] = [ssid_by_id.get(i, i) for i in d.overrides.networks]
        for band in ("band24", "band5"):
            if not ov.get(band):
                ov.pop(band, None)
        devs.append(_clean({
            "name": d.name,
            "hardware": {"mac": d.mac, "serial": d.serial, "model": d.model},
            "overrides": ov,
        }))
    doc = {
        "format": FORMAT,
        "version": VERSION,
        "exported": dt.datetime.now().astimezone().isoformat(timespec="seconds"),
        "system": {
            "name": site.name,
            "description": site.description or None,
            "device_credentials": {
                "username": site.device_username,
                "password": site.device_password if include_secrets else None,
            },
            "hive": {
                "name": site.hive.name,
                "password": site.hive.password if include_secrets else None,
                "backhaul": site.hive.backhaul,
                "mesh_failover": site.hive.mesh_failover,
                "mesh_24ghz": site.hive.mesh_24ghz,
            },
            "radio": site.radio.model_dump(),
            "wifi": wifi,
            "defaults": site.defaults.model_dump(),
            "disable_cloud": site.disable_cloud,
            "extra_cli": site.extra_cli,
        },
        "devices": devs,
    }
    header = ("# HiveControl – exportiertes System\n"
              "# Kann über 'Systeme → Importieren' erneut eingespielt werden (auch auf andere Hardware).\n")
    return header + yaml.safe_dump(_clean(doc), sort_keys=False, allow_unicode=True, default_flow_style=False)


class ImportResult:
    def __init__(self, site: Site, devices: list[Device], warnings: list[str], hardware_hints: dict[str, dict]):
        self.site = site
        self.devices = devices
        self.warnings = warnings
        self.hardware_hints = hardware_hints


def import_site(text: str, name_override: str | None = None) -> ImportResult:
    try:
        doc = yaml.safe_load(text)
    except yaml.YAMLError as exc:
        raise ValueError(f"YAML ungültig: {exc}") from exc
    if not isinstance(doc, dict) or "system" not in doc:
        raise ValueError("Keine HiveControl-Systemdatei (Schlüssel 'system' fehlt)")
    sysd = doc["system"] or {}
    warnings: list[str] = []
    if int(doc.get("version") or 1) < 2:
        sysd["defaults"] = dict(sysd.get("defaults") or {})
        if migrate_eth1_default(sysd["defaults"]):
            warnings.append("Ältere Exportdatei: ETH1-Standard des Systems auf Access umgestellt.")

    creds = sysd.get("device_credentials") or {}
    dev_pw = creds.get("password")
    if not dev_pw:
        dev_pw = gen_password(14)
        warnings.append("Kein Geräte-Passwort in der Datei – ein neues wurde erzeugt.")

    hive = dict(sysd.get("hive") or {})
    hive.setdefault("mesh_24ghz", False)        # exported before 1.2.0
    if not hive.get("password"):
        hive["password"] = gen_password(16)
        warnings.append("Kein Hive-Passwort in der Datei – ein neues wurde erzeugt.")

    wifi = []
    for w in sysd.get("wifi") or []:
        w = dict(w)
        if w.get("security", "wpa2") != "open" and not w.get("passphrase"):
            w["passphrase"] = gen_password(12)
            warnings.append(f"WLAN '{w.get('ssid')}': kein Passwort in der Datei – neues erzeugt ({w['passphrase']}).")
        wifi.append(WifiNetwork(**w))

    site = Site(
        name=name_override or sysd.get("name") or "Importiertes System",
        description=sysd.get("description") or "",
        device_username=creds.get("username") or "admin",
        device_password=dev_pw,
        hive=HiveSettings(**hive),
        radio=RadioSettings(**(sysd.get("radio") or {})),
        wifi=wifi,
        defaults=DeviceDefaults(**(sysd.get("defaults") or {})),
        disable_cloud=bool(sysd.get("disable_cloud", False)),
        extra_cli=list(sysd.get("extra_cli") or []),
    )
    id_by_ssid = {w.ssid: w.id for w in site.wifi}
    devices = []
    hints: dict[str, dict] = {}
    for i, dd in enumerate(doc.get("devices") or []):
        ov = dict(dd.get("overrides") or {})
        if ov.get("networks") is not None:
            ids = []
            for n in ov["networks"]:
                if n in id_by_ssid:
                    ids.append(id_by_ssid[n])
                else:
                    warnings.append(f"Gerät '{dd.get('name')}': unbekanntes WLAN '{n}' ignoriert")
            ov["networks"] = ids
        dev = Device(site_id=site.id, name=dd.get("name") or f"AP {i + 1}",
                     overrides=DeviceOverrides(**ov))
        hw = dd.get("hardware") or {}
        if hw:
            hints[dev.id] = {k: hw.get(k) for k in ("mac", "serial", "model")}
        devices.append(dev)
    return ImportResult(site, devices, warnings, hints)
