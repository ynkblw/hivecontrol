"""SSH session handling for the HiveOS CLI.

HiveOS only offers an interactive shell (no exec channel), so every command is
written to a PTY and the answer is read until the next ``<hostname>#`` prompt.
The pager (``--More--``) is answered automatically and the terminal output is
normalised (backspaces, ANSI codes, CR) before it is returned.
"""
from __future__ import annotations

import asyncio
import logging
import re
import time
from dataclasses import dataclass, field

import asyncssh

log = logging.getLogger("hivecontrol.ssh")

# the prompt follows a newline - or the backspaces the pager uses to erase "--More--"
PROMPT_RE = re.compile(rb"[\n\x08](?:[A-Za-z0-9_.\-]{1,64}#)*([A-Za-z0-9_.\-]{1,64})#\s?$")
BANNER_PROMPT_RE = re.compile(rb"([A-Za-z0-9_.\-]{1,64})#\s?$")
ANSI_RE = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]")
CONFIRM_RE = re.compile(rb"\((?:Y/N|y/n|yes/no)\)\s*\??\s*$", re.I)


class HiveError(Exception):
    """Generic CLI/SSH error."""


class HiveAuthError(HiveError):
    pass


class HiveConnectError(HiveError):
    pass


class HiveTimeout(HiveError):
    pass


def apply_backspaces(text: str) -> str:
    """Interpret backspaces like a terminal would (used by the pager)."""
    if "\x08" not in text:
        return text
    out: list[str] = []
    for ch in text:
        if ch == "\x08":
            if out and out[-1] != "\n":
                out.pop()
        else:
            out.append(ch)
    return "".join(out)


def normalise(raw: bytes) -> str:
    text = raw.decode("utf-8", "replace")
    text = ANSI_RE.sub("", text)
    text = apply_backspaces(text)
    text = text.replace("\r\n", "\n").replace("\r", "")
    return text


def quote_arg(value: str) -> str:
    """Quote a CLI argument for HiveOS when it contains spaces."""
    if value == "" or re.search(r"\s", value):
        return '"' + value + '"'
    return value


@dataclass
class CommandResult:
    command: str
    output: str
    ok: bool
    warning: bool = False
    duration_ms: float = 0.0

    def as_dict(self) -> dict:
        return {
            "command": self.command,
            "output": self.output,
            "ok": self.ok,
            "warning": self.warning,
            "duration_ms": round(self.duration_ms, 1),
        }


def classify_config_output(output: str) -> tuple[bool, bool]:
    """Return (ok, warning) for the output of a configuration command.

    HiveOS prints nothing when a config command succeeds. Lines starting with
    ``WARNING`` are informational, anything else is an error message.
    """
    lines = [ln.strip() for ln in output.splitlines() if ln.strip()]
    if not lines:
        return True, False
    if all(ln.upper().startswith("WARNING") for ln in lines):
        return True, True
    return False, False


@dataclass
class SessionStats:
    connected_at: float | None = None
    last_ok: float | None = None
    last_error: str | None = None
    last_latency_ms: float | None = None
    commands: int = 0
    errors: int = 0
    reconnects: int = 0
    latencies: list[float] = field(default_factory=list)

    def record(self, ms: float) -> None:
        self.last_latency_ms = ms
        self.latencies.append(ms)
        if len(self.latencies) > 30:
            self.latencies.pop(0)
        self.last_ok = time.time()
        self.commands += 1

    @property
    def avg_latency_ms(self) -> float | None:
        if not self.latencies:
            return None
        return sum(self.latencies) / len(self.latencies)


class HiveSession:
    """One interactive CLI session to a HiveOS access point."""

    def __init__(self, host: str, username: str, password: str, port: int = 22,
                 connect_timeout: float = 10.0):
        self.host = host
        self.port = port
        self.username = username
        self.password = password
        self.connect_timeout = connect_timeout
        self.conn: asyncssh.SSHClientConnection | None = None
        self.proc: asyncssh.SSHClientProcess | None = None
        self.prompt: str | None = None
        self.host_key_fingerprint: str | None = None
        self.server_version: str | None = None
        self._lock = asyncio.Lock()
        self.stats = SessionStats()

    # ------------------------------------------------------------------ connect
    async def connect(self) -> None:
        try:
            self.conn = await asyncio.wait_for(
                asyncssh.connect(
                    self.host,
                    port=self.port,
                    username=self.username,
                    password=self.password,
                    known_hosts=None,
                    client_keys=None,
                    agent_path=None,
                    preferred_auth=("password", "keyboard-interactive"),
                    keepalive_interval=20,
                    keepalive_count_max=3,
                    login_timeout=self.connect_timeout,
                ),
                timeout=self.connect_timeout + 5,
            )
        except asyncssh.PermissionDenied as exc:
            raise HiveAuthError("Anmeldung fehlgeschlagen (Benutzer/Passwort falsch)") from exc
        except (asyncio.TimeoutError, TimeoutError) as exc:
            raise HiveConnectError("Zeitüberschreitung beim Verbindungsaufbau") from exc
        except (OSError, asyncssh.Error) as exc:
            raise HiveConnectError(f"Verbindung fehlgeschlagen: {exc}") from exc

        try:
            key = self.conn.get_server_host_key()
            if key is not None:
                self.host_key_fingerprint = key.get_fingerprint("sha256")
            self.server_version = self.conn.get_extra_info("server_version")
        except Exception:  # pragma: no cover - informational only
            pass

        self.proc = await self.conn.create_process(
            term_type="vt100", term_size=(400, 1000), encoding=None)
        banner = await self._read_until(BANNER_PROMPT_RE, timeout=15, require_newline=False)
        m = BANNER_PROMPT_RE.search(banner)
        self.prompt = m.group(1).decode() if m else None
        self.stats.connected_at = time.time()
        self.stats.last_ok = time.time()
        log.info("connected to %s (%s)", self.host, self.prompt)

    async def close(self) -> None:
        try:
            if self.proc is not None:
                self.proc.close()
            if self.conn is not None:
                self.conn.close()
                try:
                    await asyncio.wait_for(self.conn.wait_closed(), 3)
                except Exception:
                    pass
        finally:
            self.proc = None
            self.conn = None

    def is_alive(self) -> bool:
        if self.conn is None or self.proc is None:
            return False
        try:
            transport_closed = self.conn._transport is None  # type: ignore[attr-defined]
        except Exception:
            transport_closed = False
        return not transport_closed and self.proc.exit_status is None

    # ------------------------------------------------------------------ reading
    async def _read_until(self, pattern: re.Pattern, timeout: float,
                          require_newline: bool = True,
                          confirm: bytes | None = None) -> bytes:
        assert self.proc is not None
        buf = b""
        more_handled = 0
        confirmed = False
        deadline = time.monotonic() + timeout
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                log.warning("timeout on %s, buffer tail: %r", self.host, buf[-400:])
                raise HiveTimeout(f"Keine Antwort von {self.host} (Timeout)")
            try:
                chunk = await asyncio.wait_for(self.proc.stdout.read(65536), remaining)
            except (asyncio.TimeoutError, TimeoutError):
                log.warning("timeout on %s, buffer tail: %r", self.host, buf[-400:])
                raise HiveTimeout(f"Keine Antwort von {self.host} (Timeout)") from None
            if not chunk:
                raise HiveConnectError("Verbindung vom Gerät geschlossen")
            buf += chunk
            idx = buf.find(b"--More--", more_handled)
            if idx != -1:
                more_handled = idx + 8
                self.proc.stdin.write(b" ")
                continue
            if confirm is not None and not confirmed and CONFIRM_RE.search(buf):
                confirmed = True
                self.proc.stdin.write(confirm)
                continue
            if require_newline:
                if pattern.search(buf):
                    return buf
            elif pattern.search(buf):
                return buf

    async def _drain(self) -> None:
        assert self.proc is not None
        while True:
            try:
                chunk = await asyncio.wait_for(self.proc.stdout.read(65536), 0.02)
            except (asyncio.TimeoutError, TimeoutError):
                return
            if not chunk:
                return

    # ------------------------------------------------------------------ commands
    async def run(self, command: str, timeout: float = 30.0,
                  confirm: bytes | None = None) -> str:
        """Run one CLI command and return its (cleaned) output."""
        if "?" in command:
            raise HiveError("Das Zeichen '?' ist in HiveOS-Befehlen nicht erlaubt")
        if self.proc is None:
            raise HiveConnectError("Nicht verbunden")
        async with self._lock:
            t0 = time.monotonic()
            try:
                await self._drain()
                self.proc.stdin.write(command.encode("utf-8") + b"\n")
                raw = await self._read_until(PROMPT_RE, timeout, confirm=confirm)
            except HiveError as exc:
                self.stats.errors += 1
                self.stats.last_error = str(exc)
                raise
            except (OSError, asyncssh.Error, BrokenPipeError) as exc:
                self.stats.errors += 1
                self.stats.last_error = str(exc)
                raise HiveConnectError(f"Verbindungsfehler: {exc}") from exc
            ms = (time.monotonic() - t0) * 1000
            self.stats.record(ms)
        text = normalise(raw)
        lines = text.split("\n")
        # first line = echo (possibly prefixed with stale prompts), last = prompt
        m = PROMPT_RE.search(raw)
        if m:
            self.prompt = m.group(1).decode()
        if lines:
            lines = lines[1:]
        if lines and lines[-1].rstrip().endswith("#"):
            lines = lines[:-1]
        return "\n".join(ln.rstrip() for ln in lines).strip("\n")

    async def configure(self, command: str, timeout: float = 30.0) -> CommandResult:
        t0 = time.monotonic()
        out = await self.run(command, timeout=timeout)
        ok, warn = classify_config_output(out)
        return CommandResult(command, out, ok, warn, (time.monotonic() - t0) * 1000)

    async def ping(self) -> float:
        t0 = time.monotonic()
        await self.run("show clock", timeout=10)
        return (time.monotonic() - t0) * 1000


async def open_session(host: str, username: str, password: str, port: int = 22,
                       timeout: float = 10.0) -> HiveSession:
    s = HiveSession(host, username, password, port=port, connect_timeout=timeout)
    await s.connect()
    return s
