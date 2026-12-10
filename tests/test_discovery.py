import pytest

from app import discovery
from app.discovery import networks_isolated, parse_networks


def test_parse_networks_normalizes_and_validates():
    assert parse_networks("192.168.1.17/24, 10.0.0.0/24;192.168.1.0/24") == ["192.168.1.0/24", "10.0.0.0/24"]
    assert parse_networks(["192.168.5.0"]) == ["192.168.5.0/24"]          # bare address -> /24
    assert parse_networks("") == []
    with pytest.raises(ValueError, match="Ungültiges Netz"):
        parse_networks("192.168.1.0/33")
    with pytest.raises(ValueError, match="zu groß"):
        parse_networks("10.0.0.0/16")


def test_networks_isolated(monkeypatch):
    monkeypatch.setattr(discovery.os.path, "exists", lambda p: p == "/.dockerenv")
    assert networks_isolated(["172.17.0.0/24"])                       # docker bridge
    assert networks_isolated(["192.168.65.0/24"])                     # Docker Desktop VM
    assert not networks_isolated(["192.168.10.0/24"])                 # real LAN (host network)
    assert not networks_isolated(["172.17.0.0/24", "192.168.1.0/24"])
    monkeypatch.setattr(discovery.os.path, "exists", lambda p: False)  # not in a container
    assert not networks_isolated(["172.17.0.0/24"])


def test_hiveos_fingerprint_via_http_server_header():
    import asyncio

    async def run():
        async def handler(reader, writer):
            await reader.read(200)
            writer.write(b"HTTP/1.1 301 Moved Permanently\r\nServer: Hiawatha v9.6\r\nLocation: https://x/\r\n\r\n")
            await writer.drain()
            writer.close()

        srv = await asyncio.start_server(handler, "127.0.0.1", 0)
        port = srv.sockets[0].getsockname()[1]
        async with srv:
            return await discovery.http_server_header("127.0.0.1", port)

    assert asyncio.run(run()) == "Hiawatha v9.6"
