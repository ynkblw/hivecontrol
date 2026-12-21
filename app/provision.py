"""Apply the desired configuration to one access point (safe apply)."""
from __future__ import annotations

import logging
import time
from typing import Awaitable, Callable

from .configgen import build_plan, generate, has_secret, mask, secret_hash
from .models import ApplyInfo, Device, Settings, Site
from .parsers import parse_running_config
from .ssh import HiveError, HiveSession, open_session

log = logging.getLogger("hivecontrol.provision")

Emit = Callable[[str, str], Awaitable[None] | None]


async def _emit(emit: Emit | None, level: str, msg: str) -> None:
    if emit is None:
        return
    res = emit(level, msg)
    if hasattr(res, "__await__"):
        await res  # type: ignore[misc]


async def read_running(session: HiveSession) -> list[str]:
    return parse_running_config(await session.run("show running-config", timeout=60))


async def preview(session: HiveSession, site: Site, device: Device) -> dict:
    running = await read_running(session)
    desired = generate(site, device)
    plan = build_plan(desired, running, device.applied_secrets, device.invisible)
    d = plan.as_dict()
    d["password_change"] = device.password != target_password(site, device)
    return d


def target_password(site: Site, device: Device) -> str:
    return device.overrides.device_password or site.device_password


async def _save(session: HiveSession, emit: Emit | None) -> None:
    out = await session.run("save config", timeout=90)
    if out.strip():
        await _emit(emit, "warn", f"save config: {out.strip()}")


async def provision(site: Site, device: Device, settings: Settings, emit: Emit | None = None,
                    session: HiveSession | None = None) -> ApplyInfo:
    """Bring ``device`` in line with ``site``. Mutates ``device`` (credentials,
    secrets, invisible lines, last_apply) – the caller persists it."""
    if not device.ip or not device.password:
        raise HiveError("Gerät hat keine IP-Adresse oder Zugangsdaten")
    own_session = session is None
    if session is None:
        session = await open_session(device.ip, device.username, device.password)
    started = time.time()
    try:
        running = await read_running(session)
        desired = generate(site, device)
        plan = build_plan(desired, running, device.applied_secrets, device.invisible)
        want_pw = target_password(site, device)
        pw_change = (device.password != want_pw) or (device.username != site.device_username)

        if plan.empty and not pw_change:
            if device.config_dirty:     # e.g. the channels of the tuner: running, but lost with the next reboot
                await _save(session, emit)
            await _emit(emit, "info", "Konfiguration ist aktuell – nichts zu tun")
            device.config_dirty = False
            device.last_apply = ApplyInfo(at=time.time(), ok=True, message="Konfiguration aktuell", commands=0)
            return device.last_apply

        await _emit(emit, "info", f"{len(plan.steps)} Konfigurationsschritte" + (" + Passwortwechsel" if pw_change else ""))

        # safety net: automatic rollback if we lose the device
        if "config rollback enable" not in running:
            await session.configure("config rollback enable")
        rb = await session.configure(f"config rollback manual wait-time {max(1, settings.rollback_minutes)}")
        rollback_armed = rb.ok
        if not rollback_armed:
            await _emit(emit, "warn", f"Rollback-Schutz nicht aktiv: {rb.output}")

        results = []
        errors: list[dict] = []
        for step in plan.steps:
            res = await session.configure(step.command)
            results.append((step, res))
            if not res.ok:
                errors.append({"command": step.display, "output": res.output})
                await _emit(emit, "error", f"{step.display} → {res.output}")
            elif res.warning:
                await _emit(emit, "warn", f"{step.display} → {res.output}")

        new_password = None
        if pw_change:
            res = await session.configure(
                f"admin root-admin {site.device_username} password {want_pw}")
            if res.ok:
                new_password = want_pw
                await _emit(emit, "info", "Admin-/SSH-Passwort geändert")
            else:
                errors.append({"command": "admin root-admin … password ***", "output": res.output})
                await _emit(emit, "error", f"Passwortwechsel fehlgeschlagen: {res.output}")

        # verify reachability with a fresh login (new password if changed)
        verify_user = site.device_username if new_password else device.username
        verify_pw = new_password or device.password
        try:
            v = await open_session(device.ip, verify_user, verify_pw, timeout=12)
            await v.run("show version", timeout=15)
            await v.close()
        except Exception as exc:  # noqa: BLE001
            msg = (f"Gerät nach Änderung nicht mehr erreichbar ({exc}). Konfiguration wird NICHT gespeichert; "
                   f"automatisches Rollback in {settings.rollback_minutes} min.")
            await _emit(emit, "error", msg)
            device.last_apply = ApplyInfo(at=time.time(), ok=False, message=msg,
                                          commands=len(results), errors=errors)
            device.config_dirty = True
            return device.last_apply

        await _save(session, emit)
        if rollback_armed:
            await session.run("clear config rollback")

        if new_password:
            device.password = new_password
            device.username = verify_user

        # learn secrets + lines that HiveOS accepts but does not show
        for step, res in results:
            if res.ok and step.line and has_secret(step.line):
                device.applied_secrets[mask(step.line)] = secret_hash(step.line)
        desired_masked = {mask(d) for d in desired}
        device.applied_secrets = {k: v for k, v in device.applied_secrets.items() if k in desired_masked}

        running2 = await read_running(session)
        run2 = {mask(r) for r in running2}
        ok_lines = {mask(step.line) for step, res in results if res.ok and step.line}
        device.invisible = [mask(d) for d in desired
                            if mask(d) not in run2 and (mask(d) in ok_lines or mask(d) in device.invisible)]
        plan2 = build_plan(desired, running2, device.applied_secrets, device.invisible)
        device.config_dirty = not plan2.empty

        ok = not errors and plan2.empty
        if ok:
            msg = f"{len(results)} Änderungen angewendet und gespeichert ({time.time() - started:.1f} s)"
        elif errors:
            msg = f"{len(errors)} von {len(results)} Befehlen fehlgeschlagen"
        else:
            msg = f"Angewendet, aber {len(plan2.steps)} Abweichungen bleiben"
        await _emit(emit, "info" if ok else "warn", msg)
        device.last_apply = ApplyInfo(at=time.time(), ok=ok, message=msg, commands=len(results), errors=errors)
        return device.last_apply
    finally:
        if own_session:
            await session.close()
