<p align="center"><img src="../web/img/logo-mark.svg" width="72" alt=""></p>
<h1 align="center">HiveControl – Handbuch</h1>

<p align="center"><a href="../README.md">← zurück zur Übersicht &amp; Installation</a></p>

**Inhalt:** [Erste Schritte](#erste-schritte) · [Funktionen](#funktionen) · [Gemeinsame Kanäle](#gemeinsame-kanäle) · [Speedtest](#speedtest) ·
[Als App](#als-app-auf-dem-smartphone) · [Plattformen](#plattformen) ·
[Konfiguration](#konfiguration) · [So wird konfiguriert](#so-wird-konfiguriert) · [Getestet](#getestet) ·
[Entwicklung](#entwicklung) · [Grenzen](#grenzen)

## Erste Schritte

1. **Einrichtungsassistent**: Konto anlegen → Standort und erstes WLAN → Verbindung der APs → fertig.
   Der Assistent speichert nur Einstellungen im Controller. **An deinen Access Points ändert sich dabei nichts.**
2. **Alle Access Points per LAN anschließen**: AP230 auf Werkseinstellungen erscheinen automatisch unter
   *Geräte → Neu gefunden*.
3. **Übernehmen**: Erst jetzt überträgt HiveControl Admin-Passwort, Hive und WLANs auf den AP.
   Bei Bedarf geht das für alle gefundenen APs auf einmal.
4. **Kabel noch dranlassen**: Kurz nach dem letzten Übernehmen stimmen die APs [gemeinsame Kanäle](#gemeinsame-kanäle)
   ab. HiveControl meldet, wann du die Kabel abziehen kannst. Mindestens ein AP bleibt am LAN.

## Funktionen

| Bereich | Was es kann |
|---|---|
| **Geräte** | Automatische Erkennung neuer AP230 (passiv über AMRP-Broadcasts + aktiver SSH-Scan, Standard-Login `admin/aerohive`), Übernehmen per Klick oder „Alle übernehmen“, Hinzufügen per IP (auch mit geändertem Passwort), Platzhalter ohne Hardware, Hardware tauschen, Verschieben zwischen Systemen, Neustart, Zurücksetzen auf Werkseinstellungen |
| **WLANs** | WPA2, WPA2/WPA3-Übergang, WPA3, Offen; Bänder (2,4/5/beide), VLAN, Client-Isolation, versteckte SSID, Client-Limit, QR-Code zum Verbinden |
| **Funk** | Kanal, Sendeleistung (je Band), 5-GHz-Kanalbreite 20/40/80 MHz, Band Steering – systemweit und pro AP überschreibbar; die Kanalliste kommt vom AP (Ländercode) |
| **Netzwerk** | Live-Topologie aller APs (Portal/Mesh-Point) mit ihren Clients, Signal und Datenrate; Client-Liste mit Filter, Details und Trennen; Backhaul *LAN + Mesh*, *Nur LAN* oder *Mesh dediziert*, zusätzlich Mesh über 2,4 GHz (abschaltbar, auch pro AP), [gemeinsame Kanäle](#gemeinsame-kanäle) für alle APs, Mesh-Failover; Ereignis bei Uplink-Wechsel LAN ↔ Mesh |
| **Speedtest** | Misst das WLAN zwischen Gerät und HiveControl [fortlaufend in beide Richtungen](#speedtest) und zeigt, über welche APs die Daten laufen |
| **Gerätekonfiguration** | Status-LEDs (Ein / Eco / Aus), ETH1-Port (Standard *Access* für Endgeräte wie Drucker; außerdem Uplink, Trunk, aus), SSH-/Admin-Passwort (pro System oder pro AP), Name → Hostname, eigene CLI-Befehle, Soll/Ist-Vergleich |
| **Terminal** | Interaktive HiveOS-CLI direkt im Browser (xterm.js über WebSocket → SSH) |
| **Systeme** | Mehrere Standorte; Export als YAML (mit oder ohne Passwörter) und Import – auch auf andere Hardware, mit Zuordnungsvorschlag per MAC |
| **SSH-Verbindungen** | Persistente Sitzung je AP, Antwortzeiten, Fehler, Neuverbindungen, Hostkey-Prüfung (TOFU, Warnung bei Änderung) |
| **Oberfläche** | Hell/Dunkel automatisch, [als App auf dem Smartphone](#als-app-auf-dem-smartphone), komplett auf Deutsch |

## Gemeinsame Kanäle

Eine Mesh-Strecke braucht auf beiden Seiten denselben Kanal, mit automatischer Wahl nimmt sich aber jeder AP seinen
eigenen. Deshalb wechseln nach der Einrichtung alle APs gleichzeitig durch die Kandidaten und messen die Auslastung:
2,4 GHz auf 1, 6 und 11, 5 GHz auf den Kanälen ohne Radar-Wartezeit (DFS). Der Kanal, der an allen Standorten am
ruhigsten ist, gilt dann fest für das ganze System.

* **Automatisch** startet das 45 Sekunden nach dem letzten Übernehmen, wenn mindestens zwei APs neu eingerichtet
  wurden, alle am LAN hängen und die Kanäle noch auf *Automatisch* stehen. Es dauert ein bis drei
  Minuten; WLAN-Clients werden dabei kurz getrennt.
* **Danach nie wieder von selbst.** Von Hand geht es jederzeit unter *Netzwerk → Mesh & Hive → Abstimmen*.
* Gemessen wird dort, wo die APs beim Einrichten stehen. Kommen sie später an einen anderen Ort, können andere
  Kanäle besser sein; änderbar unter *WLANs → Funk*.
* Mit *Nur LAN* entfällt die Abstimmung, dort sind verschiedene Kanäle besser.

## Speedtest

Der Speedtest läuft komplett im Container, es fließen keine Daten ins Internet. Download und Upload werden
gleichzeitig gemessen, bis du auf *Beenden* tippst – so siehst du beim Herumlaufen, wo das WLAN einbricht.

* **Beide Richtungen teilen sich die Funkzeit.** Für den Höchstwert einer Richtung auf *Download* oder *Upload* umschalten.
* **Gemessen wird bis zum Rechner mit HiveControl.** Hängt er selbst am WLAN oder an 100 Mbit/s, ist das die Grenze.
* **Weg über die APs:** Bei mehreren Mesh-Stufen nennt HiveOS nur das Portal. Die APs dazwischen berechnet
  HiveControl aus den gemessenen Funkstrecken (Weg mit der geringsten Funkzeit).
* **Gerät nicht erkannt?** Unter Docker Desktop sieht HiveControl die Adresse des Geräts nicht. Wähle es dann einmal aus der Liste.

## Als App auf dem Smartphone

HiveControl im Browser öffnen, dann *Mehr → Als App installieren*:

* **iPhone/iPad:** in Safari *Teilen → Zum Home-Bildschirm*. Funktioniert auch ohne HTTPS.
* **Android:** im Browsermenü *App installieren*. Das setzt HTTPS voraus (Reverse Proxy, siehe
  [Konfiguration](#konfiguration)); ohne HTTPS entsteht nur eine Verknüpfung mit Adressleiste.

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
tests/          Unit-Tests (Parser, Konfigurationsgenerator mit CLI-Simulator, Erkennung, Mesh-Wege, Kanalabstimmung, Speedtest)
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
  müssen auf demselben 2,4-GHz-Kanal funken, dafür sorgt die Kanalabstimmung. Auch sie ist bisher nur simuliert getestet.
  Schalte es nicht ab, solange ein AP nur darüber verbunden ist – er wäre danach nur noch per Kabel erreichbar.
* Der Eco-Modus der LEDs entspricht HiveOS `system led power-saving-mode`.
