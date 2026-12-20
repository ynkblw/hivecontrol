"""JSON persistence of the controller state (atomic writes)."""
from __future__ import annotations

import json
import logging
import os
import threading
from pathlib import Path

from .models import Device, Site, State

log = logging.getLogger("hivecontrol.store")


class Store:
    def __init__(self, data_dir: str | os.PathLike):
        self.dir = Path(data_dir)
        self.dir.mkdir(parents=True, exist_ok=True)
        self.path = self.dir / "state.json"
        self._lock = threading.RLock()
        self.state = self._load()

    def _load(self) -> State:
        if self.path.exists():
            try:
                raw = json.loads(self.path.read_text("utf-8"))
                old_version = raw.get("version") if isinstance(raw, dict) else None
                state = State.model_validate(raw)
            except Exception as exc:  # keep a copy of a broken file
                backup = self.path.with_suffix(".broken.json")
                self.path.replace(backup)
                log.error("state.json unreadable (%s) – moved to %s", exc, backup)
            else:
                if old_version != state.version:
                    log.info("state.json migrated from version %s to %s", old_version, state.version)
                    self._write(state)
                return state
        return State()

    def save(self) -> None:
        self._write(self.state)

    def _write(self, state: State) -> None:
        with self._lock:
            tmp = self.path.with_suffix(".tmp")
            data = state.model_dump(mode="json")
            tmp.write_text(json.dumps(data, indent=2, ensure_ascii=False), "utf-8")
            os.chmod(tmp, 0o600)
            tmp.replace(self.path)

    # ----------------------------------------------------------------- helpers
    def site(self, site_id: str) -> Site | None:
        return next((s for s in self.state.sites if s.id == site_id), None)

    def device(self, device_id: str) -> Device | None:
        return next((d for d in self.state.devices if d.id == device_id), None)

    def device_by_mac(self, mac: str | None) -> Device | None:
        if not mac:
            return None
        return next((d for d in self.state.devices if d.mac == mac), None)

    def site_devices(self, site_id: str) -> list[Device]:
        return [d for d in self.state.devices if d.site_id == site_id]

    def secret_key(self) -> bytes:
        p = self.dir / "secret.key"
        if not p.exists():
            p.write_bytes(os.urandom(32))
            os.chmod(p, 0o600)
        return p.read_bytes()
