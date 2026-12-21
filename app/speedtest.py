"""Local speed test: endless data streams between a browser and this controller.

Download and upload run at the same time until the browser stops. The browser
measures the download itself; the upload is counted here, because only the
receiver knows what really arrived. A session dies when its browser stops
asking for the status, so a closed phone never leaves traffic running.
"""
from __future__ import annotations

import asyncio
import os
import secrets
from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from time import monotonic

CHUNK = os.urandom(256 * 1024)      # random, so no proxy or driver can compress it
IDLE_SECONDS = 15.0
MAX_SESSIONS = 8


@dataclass
class Session:
    id: str = field(default_factory=lambda: secrets.token_hex(8))
    seen: float = field(default_factory=lambda: monotonic())
    up_bytes: int = 0
    closed: bool = False

    @property
    def alive(self) -> bool:
        return not self.closed and monotonic() - self.seen < IDLE_SECONDS

    def touch(self) -> None:
        self.seen = monotonic()


class SpeedTest:
    def __init__(self) -> None:
        self._sessions: dict[str, Session] = {}

    def open(self) -> Session:
        self._sessions = {k: s for k, s in self._sessions.items() if s.alive}
        if len(self._sessions) >= MAX_SESSIONS:
            raise ValueError("Zu viele Speedtests gleichzeitig")
        s = Session()
        self._sessions[s.id] = s
        return s

    def get(self, sid: str) -> Session | None:
        s = self._sessions.get(sid)
        return s if s and s.alive else None

    def close(self, sid: str) -> None:
        s = self._sessions.pop(sid, None)
        if s:
            s.closed = True


async def download(s: Session) -> AsyncIterator[bytes]:
    while s.alive:
        yield CHUNK
        # writing to a connection that is gone never waits: without a pause here the loop would
        # block the whole controller, and the cancellation of this stream could not get through
        await asyncio.sleep(0)


async def upload(s: Session, body: AsyncIterator[bytes]) -> None:
    async for part in body:
        s.up_bytes += len(part)
        if not s.alive:
            break
