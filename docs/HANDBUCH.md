<p align="center"><img src="../web/img/logo-mark.svg" width="72" alt=""></p>
<h1 align="center">HiveControl – Handbuch</h1>

<p align="center"><a href="../README.md">← zurück zur Übersicht &amp; Installation</a></p>

**Inhalt:** [Erste Schritte](#erste-schritte) · [Funktionen](#funktionen) · [Plattformen](#plattformen) ·
[Konfiguration](#konfiguration) · [So wird konfiguriert](#so-wird-konfiguriert) · [Getestet](#getestet) ·
[Entwicklung](#entwicklung) · [Grenzen](#grenzen)

## Erste Schritte

1. **Einrichtungsassistent**: Ein Zeitstrahl zeigt alle Schritte: Zugang anlegen → kurz erklärt, was
   *System* und *WLAN* sind → System und erstes WLAN → Mesh & Sicherheit → Zusammenfassung.
   Der Assistent speichert nur Einstellungen im Controller. **An deinen Access Points ändert sich dabei nichts.**
2. **Access Points anschließen**: AP230 auf Werkseinstellungen erscheinen automatisch unter
   *Geräte → Neu gefunden*.
3. **Übernehmen**: Erst jetzt überträgt HiveControl Admin-Passwort, Hive und WLANs auf den AP.
   Bei Bedarf geht das für alle gefundenen APs auf einmal.

## Funktionen

| Bereich | Was es kann |
|---|---|
| **Geräte** | Automatische Erkennung neuer AP230 (passiv über AMRP-Broadcasts + aktiver SSH-Scan, Standard-Login `admin/aerohive`), Übernehmen per Klick oder „Alle übernehmen“, Hinzufügen per IP (auch mit geändertem Passwort), Platzhalter ohne Hardware, Hardware tauschen, Verschieben zwischen Systemen, Neustart, Zurücksetzen auf Werkseinstellungen |
| **WLANs** | WPA2, WPA2/WPA3-Übergang, WPA3, Offen; Bänder (2,4/5/beide), VLAN, Client-Isolation, versteckte SSID, Client-Limit, QR-Code zum Verbinden |
| **Funk** | Kanal, Sendeleistung (je Band), 5-GHz-Kanalbreite 20/40/80 MHz, Band Steering – systemweit und pro AP überschreibbar; die Kanalliste kommt vom AP (Ländercode) |
| **Mesh & Hive** | Backhaul *LAN + WLAN-Mesh*, *Nur LAN* oder *WLAN-Mesh dediziert*, optional zusätzlich Mesh über 2,4 GHz (systemweit oder pro AP), Mesh-Failover; Live-Topologie (Portal/Mesh-Point) mit Signal, SNR und Datenrate der Funkstrecken; Ereignis bei Uplink-Wechsel LAN ↔ Mesh |
| **Clients** | Live-Liste (alle 3 s) mit Signal, SNR, Raten, Band/Kanal, Qualitätsverteilung, Client trennen |
| **Gerätekonfiguration** | Status-LEDs (Ein / Eco / Aus), ETH1-Port (Standard *Access* für Endgeräte wie Drucker; außerdem Uplink, Trunk, aus), SSH-/Admin-Passwort (pro System oder pro AP), Name → Hostname, eigene CLI-Befehle, Soll/Ist-Vergleich |
| **Terminal** | Interaktive HiveOS-CLI direkt im Browser (xterm.js über WebSocket → SSH) |
| **Systeme** | Mehrere Standorte; Export als YAML (mit oder ohne Passwörter) und Import – auch auf andere Hardware, mit Zuordnungsvorschlag per MAC |
| **SSH-Verbindungen** | Persistente Sitzung je AP, Antwortzeiten, Fehler, Neuverbindungen, Hostkey-Prüfung (TOFU, Warnung bei Änderung) |
| **Oberfläche** | Hell/Dunkel automatisch, mobil bedienbar, komplett auf Deutsch |

## Plattformen

| | Linux | macOS / Windows (Docker Desktop) |
|---|:---:|:---:|
| Weboberfläche, Konfiguration, Terminal, Monitoring | ✅ | ✅ |
| Aktive Suche nach APs (SSH-Scan + HiveOS-Fingerabdruck) | ✅ automatisch | ✅ IP-Bereich wird im Assistenten abgefragt |
| Passive Erkennung (AMRP-Broadcasts) | ✅ | – (Docker Desktop leitet keine Layer-2-Frames weiter) |
| Neue IP eines APs automatisch finden (ARP) | ✅ | – (AP wird dann über den Scan neu gefunden) |

Docker Desktop führt Container in einer kleinen Linux-VM aus und sieht dein Heimnetz nur über NAT.
HiveControl erkennt das: Der Assistent fragt dann nach dem IP-Bereich der APs (z. B. `192.168.1.0/24`).
Ohne MAC-Adresse identifiziert die Suche HiveOS-Geräte an ihren typischen Diensten (TCP 3007/5916,
Webserver „Hiawatha“). Nur solche Geräte werden mit den Standard-Zugangsdaten angesprochen, alle
anderen SSH-Geräte im Netz bleiben unberührt.

Native Windows-Container werden nicht unterstützt; Docker Desktop nutzt standardmäßig Linux-Container.

## Konfiguration

| Variable | Standard | Bedeutung |
|---|---|---|
| `HC_PORT` | `8080` | Port der Weboberfläche |
| `HC_SCAN_NETWORKS` | automatisch | IP-Bereiche für die Suche, z. B. `192.168.1.0/24,10.0.5.0/24` (je max. /20). Die Einstellung in der Oberfläche hat Vorrang. |
| `TZ` | `UTC` | Zeitzone für das Container-Log, z. B. `Europe/Berlin` |
| `HC_HOST` | `0.0.0.0` | Adresse, an die sich die Weboberfläche bindet (z. B. `127.0.0.1` hinter einem Reverse Proxy) |
| `LOG_LEVEL` | `INFO` | Detailgrad des Container-Logs (`DEBUG`, `INFO`, `WARNING`) |

Alle Daten liegen im Volume `/data` (`state.json`, Rechte 600). **Es enthält die AP-Passwörter im
Klartext** – entsprechend schützen und sichern. Für HTTPS einen Reverse Proxy davorsetzen (das
Session-Cookie wird dann automatisch `Secure`; WebSockets für das Terminal durchreichen).

## So wird konfiguriert

Jede Änderung wird – wie bei UniFi – sofort übernommen (abschaltbar unter *Einstellungen*). Pro AP:

1. Running-Config lesen, Soll-Konfiguration erzeugen, Differenz bilden. Nur verwaltete Zeilen werden
   angefasst; fremde Zeilen bleiben stehen und werden angezeigt.
2. `config rollback enable` + `config rollback manual wait-time N` (Standard 3 min) als Totmannschalter.
3. Befehle in sicherer Reihenfolge anwenden (lösen → zurücksetzen → setzen → löschen) und jede Ausgabe prüfen.
4. Mit einer **neuen** SSH-Anmeldung prüfen, dass der AP noch erreichbar ist (auch nach einem Passwortwechsel).
5. Erst dann `save config` und `clear config rollback`. Geht etwas schief, stellt der AP nach Ablauf
   der Wartezeit selbstständig die vorherige Konfiguration wieder her.

Mesh-Points (per Funk angebundene APs) werden vor den Portalen umkonfiguriert, damit sie bei
Hive-Änderungen nicht abgehängt werden. Passwörter zeigt die Running-Config nur maskiert; HiveControl
merkt sich deshalb je Gerät einen Hash der zuletzt gesetzten Werte.

## Getestet

Auf echter AP230-Hardware unter **HiveOS 10.5r2** (CLI-Referenz 10.0r5): Erkennung (passiv, per Scan und im
Docker-Bridge-Modus wie unter Docker Desktop), Übernahme, alle WLAN-Sicherheitsvarianten,
VLAN/Isolation/versteckt/Limit, Kanäle/Leistung/Breiten, Band Steering, LEDs, ETH1-Modi,
Backhaul-Modi, Hive-Umbenennung, Passwortwechsel, Cloud-Abschaltung, YAML-Export/-Import mit
Hardware-Zuordnung, Web-Terminal, Neustart/Werksreset und echter Mesh-Betrieb (eth0 eines APs
abgeschaltet → Uplink per 5-GHz-Mesh über einen Nachbar-AP, live in der Topologie sichtbar).

## Entwicklung

```
app/            FastAPI-Backend: SSH-Sitzungen, Parser, Konfigurationsgenerator, Provisionierung, Erkennung
web/            Vue 3 ohne Build-Schritt (ES-Module), CSS, Logo
tests/          Unit-Tests (Parser, Konfigurationsgenerator mit CLI-Simulator, Erkennung)
```

```bash
# Tests
docker run --rm -v "$PWD":/src -w /src python:3.12-slim sh -c "pip install -q -r requirements.txt pytest && python -m pytest -q"

# Multi-Arch-Image lokal bauen
docker buildx build --platform linux/amd64,linux/arm64 -t hivecontrol .
```

Bei jedem Push auf `main` laufen die Tests, danach baut GitHub Actions das Image für amd64 und arm64
und veröffentlicht es als `ghcr.io/ynkblw/hivecontrol:latest`. Tags `v1.2.3` erzeugen zusätzlich
versionierte Images.

## Grenzen

* Ausgelegt und getestet für den AP230. Andere Aerohive-Modelle werden erkannt, aber als „nicht getestet“ markiert.
* 2,4 GHz ist bewusst auf 20 MHz festgelegt: HiveOS lehnt 40 MHz mit den Standard-Radioprofilen ab, und
  40 MHz im 2,4-GHz-Band stört Nachbarnetze. DFS-Kanäle bietet die Oberfläche an, wenn der AP sie meldet.
* Die Client-Liste basiert auf `show station`. Während der Tests waren keine Endgeräte verbunden; das
  Format ist anhand der HiveOS-Dokumentation implementiert.
* Mesh über 2,4 GHz (`interface wifi0 mode dual`) ist noch nicht auf echter Hardware geprüft. Die beteiligten APs
  müssen auf demselben 2,4-GHz-Kanal funken; ein fester Kanal unter *WLANs → Funk* ist dafür am zuverlässigsten.
  Schalte es nicht ab, solange ein AP nur darüber verbunden ist – er wäre danach nur noch per Kabel erreichbar.
* Der Eco-Modus der LEDs entspricht HiveOS `system led power-saving-mode`.
