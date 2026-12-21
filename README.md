<p align="center">
  <img src="web/img/logo-mark.svg" width="112" alt="">
</p>
<h1 align="center">HiveControl</h1>
<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/img/sheesh-dark.png">
    <img src="docs/img/sheesh-light.png" width="80" alt="sheesh">
  </picture>
</p>
<p align="center">
  <b>Der moderne Controller für Aerohive AP230 – ohne Cloud, ohne HiveManager.</b><br>
  WLANs, Mesh und Geräte per Klick verwalten. Die HiveOS-Konfiguration entsteht automatisch<br>
  und wird sicher, mit automatischem Rollback, per SSH übertragen.
</p>
<p align="center">
  <a href="../../actions/workflows/ci.yml"><img src="../../actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <img src="https://img.shields.io/badge/Docker-amd64%20%7C%20arm64-2496ED?logo=docker&logoColor=white" alt="Docker amd64 | arm64">
  <img src="https://img.shields.io/badge/Linux%20%C2%B7%20macOS%20%C2%B7%20Windows-supported-34C759" alt="Linux, macOS, Windows">
  <img src="https://img.shields.io/badge/HiveOS-10.x-F4BF40" alt="HiveOS 10.x">
</p>

<p align="center">
  <img src="docs/img/app-overview.png" width="24%" alt="Übersicht">
  <img src="docs/img/app-network.png" width="24%" alt="Netzwerk: Topologie mit Clients">
  <img src="docs/img/app-speedtest.png" width="24%" alt="Speedtest mit dem Weg über die Access Points">
</p>

---

## Installation

Voraussetzung ist [Docker](https://docs.docker.com/get-docker/), auf Windows und macOS also
Docker Desktop. Das Image gibt es für **amd64** (Intel/AMD) und **arm64** (Apple Silicon, Raspberry Pi 4/5).

**🐧 Linux**: volle Funktion inklusive automatischer Erkennung im LAN:

```bash
docker run -d --name hivecontrol --restart unless-stopped --network host --cap-add NET_RAW -v hivecontrol-data:/data ghcr.io/ynkblw/hivecontrol:latest
```

**macOS** und **Windows** (Docker Desktop; dieselbe Zeile funktioniert im Terminal, in PowerShell und in der Eingabeaufforderung):

```bash
docker run -d --name hivecontrol --restart unless-stopped -p 8080:8080 -v hivecontrol-data:/data ghcr.io/ynkblw/hivecontrol:latest
```

Danach **http://localhost:8080** öffnen (bzw. `http://<IP-des-Rechners>:8080` von einem anderen Gerät aus).
Der Einrichtungsassistent führt durch den Rest.

<details>
<summary><b>Alternativ: Docker Compose oder aus dem Quellcode bauen</b></summary>

```bash
git clone https://github.com/ynkblw/hivecontrol.git && cd hivecontrol && docker compose up -d
```

Compose lädt das fertige Image oder baut es aus dem Quellcode, falls es nicht verfügbar ist. Für
Windows/macOS in der [`docker-compose.yml`](docker-compose.yml) die markierten Zeilen umstellen
(`ports` statt `network_mode: host`). Ohne Compose:

```bash
docker build -t hivecontrol . && docker run -d --name hivecontrol --restart unless-stopped --network host --cap-add NET_RAW -v hivecontrol-data:/data hivecontrol
```
</details>

### Aktualisieren

```bash
docker pull ghcr.io/ynkblw/hivecontrol:latest && docker rm -f hivecontrol
```

Dann die Installationszeile von oben erneut ausführen. Einstellungen und Geräte bleiben im Volume
`hivecontrol-data` erhalten.

## Dokumentation

Alles Weitere steht im **[Handbuch](docs/HANDBUCH.md)**:

* [Erste Schritte](docs/HANDBUCH.md#erste-schritte) – vom Einrichtungsassistenten bis zum ersten übernommenen AP
* [Funktionen](docs/HANDBUCH.md#funktionen) – was HiveControl alles kann
* [Speedtest](docs/HANDBUCH.md#speedtest) und [App fürs Smartphone](docs/HANDBUCH.md#als-app-auf-dem-smartphone)
* [Plattformen](docs/HANDBUCH.md#plattformen) – Unterschiede zwischen Linux und Docker Desktop (Windows/macOS)
* [Konfiguration](docs/HANDBUCH.md#konfiguration) – Umgebungsvariablen, Daten, HTTPS
* [So wird konfiguriert](docs/HANDBUCH.md#so-wird-konfiguriert) – Ablauf mit Totmannschalter und Rollback
* [Getestet](docs/HANDBUCH.md#getestet), [Entwicklung](docs/HANDBUCH.md#entwicklung), [Grenzen](docs/HANDBUCH.md#grenzen)
