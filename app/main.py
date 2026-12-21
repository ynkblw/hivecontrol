"""HiveControl – web controller for Aerohive AP230 access points."""
from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Optional

import asyncssh
from fastapi import Depends, FastAPI, HTTPException, Request, Response, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ValidationError
from starlette.datastructures import MutableHeaders

from . import auth, speedtest
from .controller import Controller
from .discovery import parse_networks
from .models import (AdminUser, Device, DeviceDefaults, DeviceOverrides, HiveSettings, RadioSettings,
                     Settings, Site, WifiNetwork, check_cli_text, gen_password)
from .parsers import hive_mac
from .ssh import HiveAuthError, HiveError
from .yamlio import export_site, import_site

logging.basicConfig(level=os.environ.get("LOG_LEVEL", "INFO"),
                    format="%(asctime)s %(levelname)s %(name)s: %(message)s")
logging.getLogger("asyncssh").setLevel(logging.WARNING)

DATA_DIR = os.environ.get("HC_DATA", "/data")
WEB_DIR = Path(os.environ.get("HC_WEB", Path(__file__).resolve().parent.parent / "web"))

ctl: Controller | None = None


@asynccontextmanager
async def lifespan(app: FastAPI):
    global ctl
    ctl = Controller(DATA_DIR)
    await ctl.start()
    yield
    await ctl.stop()


app = FastAPI(title="HiveControl", lifespan=lifespan, docs_url="/api/docs", openapi_url="/api/openapi.json")


def C() -> Controller:
    assert ctl is not None
    return ctl


# ----------------------------------------------------------------- errors
@app.exception_handler(ValidationError)
async def _validation(_req, exc: ValidationError):
    msgs = []
    for e in exc.errors():
        m = e.get("msg", "")
        m = m.replace("Value error, ", "")
        msgs.append(m)
    return JSONResponse({"detail": "; ".join(msgs)}, status_code=422)


@app.exception_handler(ValueError)
async def _value(_req, exc: ValueError):
    return JSONResponse({"detail": str(exc)}, status_code=400)


@app.exception_handler(HiveAuthError)
async def _hauth(_req, exc: HiveAuthError):
    return JSONResponse({"detail": str(exc)}, status_code=409)


@app.exception_handler(HiveError)
async def _hive(_req, exc: HiveError):
    return JSONResponse({"detail": str(exc)}, status_code=502)


# ----------------------------------------------------------------- auth
def _authed(token: str | None) -> bool:
    st = C().store.state
    if st.admin is None:
        return False
    return auth.check_token(C().store.secret_key(), token, st.admin.username, st.admin.password_hash)


def require_auth(request: Request) -> None:
    if not _authed(request.cookies.get(auth.COOKIE)):
        raise HTTPException(401, "Nicht angemeldet")


def _set_cookie(resp: Response, request: Request) -> None:
    st = C().store.state
    token = auth.make_token(C().store.secret_key(), st.admin.username, st.admin.password_hash)
    resp.set_cookie(auth.COOKIE, token, max_age=auth.SESSION_TTL, httponly=True, samesite="strict",
                    secure=request.url.scheme == "https")


class LoginBody(BaseModel):
    username: str
    password: str


@app.get("/api/setup/status")
async def setup_status():
    st = C().store.state
    out = {"needs_setup": st.admin is None, "has_sites": bool(st.sites)}
    if st.admin is None:  # network hints only matter for the wizard
        out["networks"] = C().scan_networks()
        out["networks_isolated"] = C().networks_isolated()
    return out


class SetupWifi(BaseModel):
    ssid: str
    security: str = "wpa2"
    passphrase: Optional[str] = None
    vlan: Optional[int] = None


class SetupBody(BaseModel):
    username: str
    password: str
    site_name: str
    hive_name: str
    hive_password: Optional[str] = None
    backhaul: str = "auto"
    device_password: Optional[str] = None
    wifi: Optional[SetupWifi] = None
    disable_cloud: bool = False
    scan_networks: list[str] = []


@app.post("/api/setup")
async def setup(body: SetupBody, request: Request):
    st = C().store.state
    if st.admin is not None:
        raise HTTPException(403, "Einrichtung bereits abgeschlossen")
    if len(body.username.strip()) < 3 or len(body.password) < 8:
        raise ValueError("Benutzername mind. 3 Zeichen, Passwort mind. 8 Zeichen")
    nets = parse_networks(body.scan_networks)
    site = Site(
        name=body.site_name,
        hive=HiveSettings(name=body.hive_name, password=body.hive_password or gen_password(16),
                          backhaul=body.backhaul),
        device_password=body.device_password or gen_password(14),
        disable_cloud=body.disable_cloud,
    )
    if body.wifi and body.wifi.ssid:
        site.wifi.append(WifiNetwork(**body.wifi.model_dump()))
    st.admin = AdminUser(username=body.username.strip(), password_hash=auth.hash_password(body.password))
    st.sites.append(site)
    st.current_site = site.id
    if nets:
        st.settings.scan_networks = nets
    C().store.save()
    C().event("info", f"Ersteinrichtung abgeschlossen – System '{site.name}' angelegt", site_id=site.id)
    if nets:
        asyncio.get_event_loop().create_task(C().scan(reason="setup"))
    resp = JSONResponse({"ok": True, "site_id": site.id})
    _set_cookie(resp, request)
    return resp


@app.post("/api/auth/login")
async def login(body: LoginBody, request: Request):
    st = C().store.state
    await asyncio.sleep(0.3)
    if st.admin is None or body.username != st.admin.username or not auth.verify_password(body.password, st.admin.password_hash):
        raise HTTPException(401, "Benutzername oder Passwort falsch")
    resp = JSONResponse({"ok": True})
    _set_cookie(resp, request)
    return resp


@app.post("/api/auth/logout")
async def logout():
    resp = JSONResponse({"ok": True})
    resp.delete_cookie(auth.COOKIE)
    return resp


@app.get("/api/auth/me", dependencies=[Depends(require_auth)])
async def me():
    return {"username": C().store.state.admin.username}


class PasswordBody(BaseModel):
    current: str
    new: str


@app.post("/api/auth/password", dependencies=[Depends(require_auth)])
async def change_password(body: PasswordBody, request: Request):
    st = C().store.state
    if not auth.verify_password(body.current, st.admin.password_hash):
        raise HTTPException(400, "Aktuelles Passwort ist falsch")
    if len(body.new) < 8:
        raise ValueError("Neues Passwort: mindestens 8 Zeichen")
    st.admin.password_hash = auth.hash_password(body.new)
    C().store.save()
    resp = JSONResponse({"ok": True})
    _set_cookie(resp, request)
    return resp


# ----------------------------------------------------------------- helpers
def _site(sid: str) -> Site:
    s = C().store.site(sid)
    if s is None:
        raise HTTPException(404, "System nicht gefunden")
    return s


def _device(did: str) -> Device:
    d = C().store.device(did)
    if d is None:
        raise HTTPException(404, "Gerät nicht gefunden")
    return d


def _site_summary(s: Site) -> dict:
    devs = C().store.site_devices(s.id)
    rts = [C().runtimes.get(d.id) for d in devs]
    return {
        "id": s.id, "name": s.name, "description": s.description,
        "devices": len(devs),
        "online": sum(1 for r in rts if r and r.state == "online"),
        "clients": sum(len(r.status.get("clients", [])) for r in rts if r),
        "wifi": len(s.wifi),
        "hive": s.hive.name,
        "backhaul": s.hive.backhaul,
        "tuning": C().tuner.state(s.id),
    }


AUTH = [Depends(require_auth)]


# ----------------------------------------------------------------- sites
@app.get("/api/sites", dependencies=AUTH)
async def list_sites():
    st = C().store.state
    return {"sites": [_site_summary(s) for s in st.sites], "current": st.current_site}


class SiteCreate(BaseModel):
    name: str
    description: str = ""
    hive_name: Optional[str] = None


@app.post("/api/sites", dependencies=AUTH)
async def create_site(body: SiteCreate):
    hive = HiveSettings(name=body.hive_name) if body.hive_name else HiveSettings(
        name=re.sub(r"[^A-Za-z0-9_-]", "-", body.name.strip())[:32].strip("-") or "hive-1")
    site = Site(name=body.name, description=body.description, hive=hive)
    C().store.state.sites.append(site)
    C().store.state.current_site = site.id
    C().store.save()
    C().event("info", f"System '{site.name}' angelegt", site_id=site.id)
    return site.model_dump()


@app.get("/api/sites/{sid}", dependencies=AUTH)
async def get_site(sid: str):
    s = _site(sid)
    C().store.state.current_site = sid
    return {**s.model_dump(), "summary": _site_summary(s)}


class SiteUpdate(BaseModel):
    name: Optional[str] = None
    description: Optional[str] = None
    device_password: Optional[str] = None
    hive: Optional[dict] = None
    radio: Optional[dict] = None
    defaults: Optional[dict] = None
    disable_cloud: Optional[bool] = None
    extra_cli: Optional[list[str]] = None


@app.put("/api/sites/{sid}", dependencies=AUTH)
async def update_site(sid: str, body: SiteUpdate):
    s = _site(sid)
    data = s.model_dump()
    upd = body.model_dump(exclude_none=True)
    for k in ("hive", "radio", "defaults"):
        if k in upd:
            merged = {**data[k], **upd[k]}
            if k == "radio":
                for b in ("band24", "band5"):
                    if b in upd[k]:
                        merged[b] = {**data[k][b], **upd[k][b]}
            upd[k] = merged
    data.update(upd)
    new = Site.model_validate(data)
    config_change = any(k in upd for k in ("device_password", "hive", "radio", "defaults", "disable_cloud", "extra_cli"))
    idx = C().store.state.sites.index(s)
    C().store.state.sites[idx] = new
    C().store.save()
    if config_change:
        C().mark_dirty(sid)
    return new.model_dump()


@app.delete("/api/sites/{sid}", dependencies=AUTH)
async def delete_site(sid: str, force: bool = False):
    s = _site(sid)
    devs = C().store.site_devices(sid)
    if any(d.mac for d in devs) and not force:
        raise HTTPException(409, "Das System enthält noch Geräte. Bitte zuerst entfernen oder verschieben.")
    if len(C().store.state.sites) <= 1:
        raise HTTPException(409, "Das letzte System kann nicht gelöscht werden")
    for d in devs:
        await C().forget(d.id)
    C().store.state.sites = [x for x in C().store.state.sites if x.id != sid]
    if C().store.state.current_site == sid:
        C().store.state.current_site = C().store.state.sites[0].id
    C().store.save()
    C().event("info", f"System '{s.name}' gelöscht")
    return {"ok": True}


@app.get("/api/sites/{sid}/export", dependencies=AUTH)
async def export(sid: str, secrets: bool = True):
    s = _site(sid)
    text = export_site(s, C().store.site_devices(sid), include_secrets=secrets)
    fname = re.sub(r"[^A-Za-z0-9_-]+", "-", s.name).strip("-") or "system"
    return PlainTextResponse(text, media_type="application/x-yaml",
                             headers={"Content-Disposition": f'attachment; filename="{fname}.yaml"'})


class ImportBody(BaseModel):
    yaml: str
    name: Optional[str] = None
    auto_bind: bool = True


@app.post("/api/sites/import", dependencies=AUTH)
async def import_yaml(body: ImportBody):
    res = import_site(body.yaml, body.name)
    store = C().store
    names = {s.name for s in store.state.sites}
    if res.site.name in names:
        res.site.name = f"{res.site.name} (Import)"
    store.state.sites.append(res.site)
    store.state.devices.extend(res.devices)
    store.state.current_site = res.site.id
    store.save()
    C().event("info", f"System '{res.site.name}' aus YAML importiert ({len(res.devices)} Geräteplätze)", site_id=res.site.id)
    # suggestions: hardware hints that match adopted or discovered devices
    suggestions = {}
    for dev_id, hint in res.hardware_hints.items():
        mac = (hint or {}).get("mac")
        if not mac:
            continue
        existing = store.device_by_mac(mac)
        if existing:
            suggestions[dev_id] = {"type": "device", "device_id": existing.id, "name": existing.name, "mac": mac}
        else:
            f = next((f for f in C().discovered.values() if f.mac == mac), None)
            if f:
                suggestions[dev_id] = {"type": "discovered", "ip": f.ip, "mac": mac}
    return {"site": res.site.model_dump(), "devices": [C().device_public(d) for d in res.devices],
            "warnings": res.warnings, "hints": res.hardware_hints, "suggestions": suggestions}


@app.post("/api/sites/{sid}/apply", dependencies=AUTH)
async def apply_site(sid: str):
    _site(sid)
    job = C().start_apply(sid, None, title="Konfiguration auf alle Geräte anwenden")
    return job.public()


@app.post("/api/sites/{sid}/tune", dependencies=AUTH)
async def tune_site(sid: str):
    _site(sid)
    C().tuner.start(sid)
    return C().tuner.state(sid)


# ----------------------------------------------------------------- wifi
@app.post("/api/sites/{sid}/wifi", dependencies=AUTH)
async def add_wifi(sid: str, body: dict):
    s = _site(sid)
    body.pop("id", None)
    w = WifiNetwork(**body)
    if any(x.ssid == w.ssid for x in s.wifi):
        raise ValueError(f"Ein WLAN mit dem Namen '{w.ssid}' existiert bereits")
    s.wifi.append(w)
    C().store.save()
    C().event("info", f"WLAN '{w.ssid}' angelegt", site_id=sid)
    C().mark_dirty(sid)
    return w.model_dump()


@app.put("/api/sites/{sid}/wifi/{wid}", dependencies=AUTH)
async def update_wifi(sid: str, wid: str, body: dict):
    s = _site(sid)
    w = next((x for x in s.wifi if x.id == wid), None)
    if w is None:
        raise HTTPException(404, "WLAN nicht gefunden")
    data = {**w.model_dump(), **body, "id": wid}
    new = WifiNetwork(**data)
    if any(x.ssid == new.ssid and x.id != wid for x in s.wifi):
        raise ValueError(f"Ein WLAN mit dem Namen '{new.ssid}' existiert bereits")
    s.wifi[s.wifi.index(w)] = new
    C().store.save()
    C().event("info", f"WLAN '{new.ssid}' geändert", site_id=sid)
    C().mark_dirty(sid)
    return new.model_dump()


@app.delete("/api/sites/{sid}/wifi/{wid}", dependencies=AUTH)
async def delete_wifi(sid: str, wid: str):
    s = _site(sid)
    w = next((x for x in s.wifi if x.id == wid), None)
    if w is None:
        raise HTTPException(404, "WLAN nicht gefunden")
    s.wifi.remove(w)
    for d in C().store.site_devices(sid):
        if d.overrides.networks and wid in d.overrides.networks:
            d.overrides.networks.remove(wid)
    C().store.save()
    C().event("info", f"WLAN '{w.ssid}' gelöscht", site_id=sid)
    C().mark_dirty(sid)
    return {"ok": True}


# ----------------------------------------------------------------- devices
@app.get("/api/devices", dependencies=AUTH)
async def list_devices(site_id: Optional[str] = None):
    devs = [d for d in C().store.state.devices if site_id is None or d.site_id == site_id]
    return {"devices": [C().device_public(d) for d in devs]}


class SlotBody(BaseModel):
    site_id: str
    name: str


@app.post("/api/devices", dependencies=AUTH)
async def create_slot(body: SlotBody):
    _site(body.site_id)
    d = Device(site_id=body.site_id, name=body.name)
    C().store.state.devices.append(d)
    C().store.save()
    return C().device_public(d)


@app.get("/api/devices/{did}", dependencies=AUTH)
async def get_device(did: str):
    return C().device_public(_device(did), detail=True)


class DeviceUpdate(BaseModel):
    name: Optional[str] = None
    overrides: Optional[dict] = None


@app.put("/api/devices/{did}", dependencies=AUTH)
async def update_device(did: str, body: DeviceUpdate):
    d = _device(did)
    changed = False
    if body.name is not None and body.name.strip() != d.name:
        d.name = Device(site_id=d.site_id, name=body.name).name
        changed = True
    if body.overrides is not None:
        cur = d.overrides.model_dump()
        for k, v in body.overrides.items():
            if k in ("band24", "band5") and isinstance(v, dict):
                if k == "band24" and v.get("width") not in (None, 20):
                    raise ValueError("2,4 GHz unterstützt nur 20 MHz Kanalbreite")
                cur[k] = {**cur[k], **v}
            else:
                cur[k] = v
        d.overrides = DeviceOverrides.model_validate(cur)
        changed = True
    C().store.save()
    if changed:
        C().mark_dirty(d.site_id, [d.id])
    return C().device_public(d)


@app.delete("/api/devices/{did}", dependencies=AUTH)
async def delete_device(did: str, reset: bool = False):
    _device(did)
    await C().forget(did, factory_reset=reset)
    if reset:
        asyncio.get_event_loop().call_later(150, lambda: asyncio.ensure_future(C().scan(reason="after-reset")))
    return {"ok": True}


@app.post("/api/devices/{did}/provision", dependencies=AUTH)
async def provision_device(did: str):
    d = _device(did)
    if not d.mac:
        raise ValueError("Diesem Geräteplatz ist noch keine Hardware zugeordnet")
    job = C().start_apply(d.site_id, [d.id], title=f"{d.name}: Konfiguration anwenden")
    return job.public()


@app.post("/api/devices/{did}/reconnect", dependencies=AUTH)
async def reconnect_device(did: str):
    _device(did)
    rt = C().runtimes.get(did)
    if rt:
        await rt.reconnect()
    return {"ok": True}


@app.post("/api/devices/{did}/reboot", dependencies=AUTH)
async def reboot_device(did: str):
    _device(did)
    await C().reboot(did)
    return {"ok": True}


@app.get("/api/devices/{did}/credentials", dependencies=AUTH)
async def device_credentials(did: str):
    d = _device(did)
    C().event("info", f"Zugangsdaten von {d.name} angezeigt", device=d)
    return {"username": d.username, "password": d.password}


@app.get("/api/devices/{did}/config", dependencies=AUTH)
async def device_config(did: str):
    _device(did)
    return await C().preview(did)


class AssignBody(BaseModel):
    source_device_id: Optional[str] = None
    ip: Optional[str] = None
    username: Optional[str] = None
    password: Optional[str] = None


@app.post("/api/devices/{did}/assign", dependencies=AUTH)
async def assign_device(did: str, body: AssignBody):
    d = _device(did)
    if body.source_device_id:
        dev, job = await C().assign_hardware(did, body.source_device_id)
    elif body.ip:
        dev, job = await C().adopt(body.ip, d.site_id, None, body.username, body.password, slot_id=did)
    else:
        raise ValueError("Bitte Hardware auswählen")
    return {"device": C().device_public(dev), "job": job.public()}


class MoveBody(BaseModel):
    site_id: str


@app.post("/api/devices/{did}/move", dependencies=AUTH)
async def move_device(did: str, body: MoveBody):
    d = _device(did)
    target = _site(body.site_id)
    old = d.site_id
    d.site_id = target.id
    d.overrides.networks = None
    C().store.save()
    C().event("info", f"{d.name} in System '{target.name}' verschoben", device=d)
    if d.mac:
        C().mark_dirty(target.id, [d.id])
    return C().device_public(d)


class CommandBody(BaseModel):
    command: str


@app.post("/api/devices/{did}/kick", dependencies=AUTH)
async def kick_client(did: str, body: dict):
    _device(did)
    mac = body.get("mac") or ""
    if not re.match(r"^[0-9a-fA-F:.\-]{12,17}$", mac):
        raise ValueError("Ungültige MAC-Adresse")
    out = await C().run_command(did, f"clear auth station mac {hive_mac(mac)}")
    return {"ok": not out.strip(), "output": out}


# ----------------------------------------------------------------- discovery
@app.get("/api/discovery", dependencies=AUTH)
async def discovery():
    c = C()
    return {
        "devices": c.discovery_list(),
        "scan": c.scan_state,
        "networks": c.scan_networks(),
        "networks_isolated": c.networks_isolated(),
        "passive": {"available": c.passive.available, "error": c.passive.error, "seen": len(c.passive.seen)},
    }


@app.post("/api/discovery/scan", dependencies=AUTH)
async def discovery_scan():
    asyncio.get_event_loop().create_task(C().scan(reason="manual"))
    await asyncio.sleep(0.1)
    return C().scan_state


class ProbeBody(BaseModel):
    ip: str
    username: str = "admin"
    password: str = "aerohive"


@app.post("/api/discovery/probe", dependencies=AUTH)
async def discovery_probe(body: ProbeBody):
    f = await C().probe_manual(body.ip.strip(), body.username, body.password)
    if f.status in ("locked",):
        raise HTTPException(409, "Anmeldung fehlgeschlagen – Benutzername/Passwort prüfen")
    if f.status == "error":
        raise HTTPException(502, f.message or "Gerät nicht erreichbar")
    return f.public()


class AdoptBody(BaseModel):
    ip: str
    site_id: str
    name: Optional[str] = None
    username: Optional[str] = None
    password: Optional[str] = None


@app.post("/api/discovery/adopt", dependencies=AUTH)
async def discovery_adopt(body: AdoptBody):
    dev, job = await C().adopt(body.ip, body.site_id, body.name, body.username, body.password)
    return {"device": C().device_public(dev), "job": job.public()}


# ----------------------------------------------------------------- monitoring
@app.get("/api/overview", dependencies=AUTH)
async def overview(site_id: str):
    c = C()
    s = _site(site_id)
    devs = [c.device_public(d) for d in c.store.site_devices(site_id)]
    clients = c.clients(site_id)
    per_ap_hist = {}
    for d in c.store.site_devices(site_id):
        rt = c.runtimes.get(d.id)
        if rt:
            per_ap_hist[d.id] = list(rt.history)[-180:]
    # combine: for every 30s bucket take latest value per AP and sum
    series: dict[int, dict[str, int]] = {}
    for did, hist in per_ap_hist.items():
        for h in hist:
            b = h["ts"] // 30 * 30
            series.setdefault(b, {})[did] = h["clients"]
    hist = [{"ts": b, "clients": sum(v.values())} for b, v in sorted(series.items())][-120:]
    events = [e for e in c.events if e.get("site_id") in (site_id, None)][-30:][::-1]
    return {
        "site": _site_summary(s),
        "devices": devs,
        "clients": len(clients),
        "clients_by_band": {"2.4": sum(1 for x in clients if x.get("band") == "2.4"),
                            "5": sum(1 for x in clients if x.get("band") == "5")},
        "clients_by_ssid": {w.ssid: sum(1 for x in clients if x.get("ssid") == w.ssid) for w in s.wifi},
        "wifi": [w.model_dump(exclude={"passphrase"}) for w in s.wifi],
        "history": hist,
        "events": events,
        "discovered": len(c.discovery_list()),
        "jobs": [j.public() for j in sorted(c.jobs.values(), key=lambda j: j.created)[-5:][::-1]],
    }


@app.get("/api/clients", dependencies=AUTH)
async def clients(site_id: Optional[str] = None):
    return {"clients": C().clients(site_id), "ts": time.time()}


@app.get("/api/topology", dependencies=AUTH)
async def topology(site_id: str):
    _site(site_id)
    return C().topology(site_id)


@app.get("/api/health", dependencies=AUTH)
async def health():
    return {"sessions": C().health(), "ts": time.time()}


@app.get("/api/events", dependencies=AUTH)
async def events(site_id: Optional[str] = None):
    ev = [e for e in C().events if site_id is None or e.get("site_id") in (site_id, None)]
    return {"events": ev[::-1][:300]}


@app.get("/api/jobs", dependencies=AUTH)
async def jobs():
    return {"jobs": [j.public() for j in sorted(C().jobs.values(), key=lambda j: j.created, reverse=True)]}


@app.get("/api/jobs/{jid}", dependencies=AUTH)
async def job(jid: str):
    j = C().jobs.get(jid)
    if not j:
        raise HTTPException(404, "Job nicht gefunden")
    return j.public()


# ----------------------------------------------------------------- speed test
SPEED = speedtest.SpeedTest()


def _speed_session(sid: str) -> speedtest.Session:
    s = SPEED.get(sid)
    if s is None:
        raise HTTPException(410, "Speedtest beendet")
    return s


@app.post("/api/speedtest", dependencies=AUTH)
async def speed_start():
    return {"id": SPEED.open().id}


@app.get("/api/speedtest/{sid}/down", dependencies=AUTH)
async def speed_down(sid: str):
    return StreamingResponse(speedtest.download(_speed_session(sid)), media_type="application/octet-stream",
                             headers={"X-Accel-Buffering": "no"})


@app.post("/api/speedtest/{sid}/up", dependencies=AUTH, status_code=204)
async def speed_up(sid: str, request: Request):
    await speedtest.upload(_speed_session(sid), request.stream())


@app.get("/api/speedtest/{sid}", dependencies=AUTH)
async def speed_status(sid: str, request: Request, mac: Optional[str] = None):
    s = _speed_session(sid)
    s.touch()
    C().poll_soon(2.5)
    return {"t": time.monotonic(), "up_bytes": s.up_bytes,
            **C().client_path(request.client.host if request.client else None, mac)}


@app.delete("/api/speedtest/{sid}", dependencies=AUTH)
async def speed_stop(sid: str):
    SPEED.close(sid)
    return {"ok": True}


# ----------------------------------------------------------------- settings
@app.get("/api/settings", dependencies=AUTH)
async def get_settings():
    st = C().store.state
    return {**st.settings.model_dump(), "auto_networks": C().scan_networks() if not st.settings.scan_networks else []}


@app.put("/api/settings", dependencies=AUTH)
async def put_settings(body: dict):
    st = C().store.state
    data = {**st.settings.model_dump(), **{k: v for k, v in body.items() if k in Settings.model_fields}}
    new = Settings.model_validate(data)
    new.scan_networks = parse_networks(new.scan_networks)
    st.settings = new
    C().store.save()
    return new.model_dump()


@app.get("/api/system", dependencies=AUTH)
async def system_info():
    return {"version": "1.4.1", "data_dir": DATA_DIR, "devices": len(C().store.state.devices),
            "passive_discovery": C().passive.available}


# ----------------------------------------------------------------- terminal
@app.websocket("/api/devices/{did}/terminal")
async def terminal(ws: WebSocket, did: str):
    if not _authed(ws.cookies.get(auth.COOKIE)):
        await ws.close(code=4401)
        return
    await ws.accept()
    dev = C().store.device(did)
    if dev is None or not dev.ip or not dev.password:
        await ws.send_text(json.dumps({"t": "err", "d": "Gerät hat keine Zugangsdaten / IP"}))
        await ws.close()
        return
    cols, rows = 120, 32
    try:
        first = await asyncio.wait_for(ws.receive_text(), 5)
        msg = json.loads(first)
        if msg.get("t") == "r":
            cols, rows = int(msg.get("c", cols)), int(msg.get("r", rows))
    except Exception:
        pass
    await ws.send_text(json.dumps({"t": "info", "d": f"Verbinde mit {dev.username}@{dev.ip} …"}))
    try:
        conn = await asyncio.wait_for(asyncssh.connect(
            dev.ip, username=dev.username, password=dev.password, known_hosts=None, client_keys=None,
            agent_path=None, preferred_auth=("password", "keyboard-interactive"), keepalive_interval=30), 15)
        proc = await conn.create_process(term_type="xterm-256color", term_size=(cols, rows), encoding=None)
    except Exception as exc:  # noqa: BLE001
        await ws.send_text(json.dumps({"t": "err", "d": f"SSH-Verbindung fehlgeschlagen: {exc}"}))
        await ws.close()
        return
    C().event("info", f"Web-Terminal zu {dev.name} geöffnet", device=dev)

    async def ssh_to_ws():
        while True:
            data = await proc.stdout.read(8192)
            if not data:
                break
            await ws.send_bytes(data)

    async def ws_to_ssh():
        while True:
            msg = await ws.receive()
            if msg.get("type") == "websocket.disconnect":
                break
            if msg.get("bytes"):
                proc.stdin.write(msg["bytes"])
            elif msg.get("text"):
                try:
                    m = json.loads(msg["text"])
                except ValueError:
                    continue
                if m.get("t") == "i":
                    proc.stdin.write(m.get("d", "").encode())
                elif m.get("t") == "r":
                    try:
                        proc.change_terminal_size(int(m["c"]), int(m["r"]))
                    except Exception:
                        pass

    tasks = [asyncio.create_task(ssh_to_ws()), asyncio.create_task(ws_to_ssh())]
    try:
        await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
    except WebSocketDisconnect:
        pass
    finally:
        for t in tasks:
            t.cancel()
        try:
            proc.close()
            conn.close()
        except Exception:
            pass
        try:
            await ws.send_text(json.dumps({"t": "info", "d": "Verbindung beendet"}))
            await ws.close()
        except Exception:
            pass


# ----------------------------------------------------------------- static web
class CacheHeaders:
    """Plain ASGI middleware: it only touches the headers, the speed test streams pass untouched."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        p = scope["path"]

        async def send_with_headers(msg):
            if msg["type"] == "http.response.start":
                headers = MutableHeaders(scope=msg)
                if p.startswith("/static/vendor/"):
                    headers.setdefault("Cache-Control", "public, max-age=86400")
                elif p.startswith("/static/"):
                    # app code changes with every update: always revalidate (ETag/Last-Modified -> 304)
                    headers["Cache-Control"] = "no-cache"
                elif p.startswith("/api/"):
                    headers.setdefault("Cache-Control", "no-store")
            await send(msg)

        await self.app(scope, receive, send_with_headers)


app.add_middleware(CacheHeaders)


if WEB_DIR.exists():
    app.mount("/static", StaticFiles(directory=WEB_DIR), name="static")


@app.get("/{path:path}", include_in_schema=False)
async def spa(path: str):
    if path.startswith("api/"):
        raise HTTPException(404)
    index = WEB_DIR / "index.html"
    if not index.exists():
        return PlainTextResponse("Web-Oberfläche nicht gefunden", status_code=500)
    return FileResponse(index, headers={"Cache-Control": "no-cache"})
