# Sport-Monitor

Persönliche Web-App, die Garmin Connect und Apple Health zusammenführt und Trainings- und
Recovery-KPIs zeigt. Für eine Person gedacht, geschützt durch ein Passwort.

## Auf dem eigenen Rechner starten

Nötig ist nur [Python](https://www.python.org/downloads/) ab 3.12. Dann in diesem Ordner:

```bash
python3 start.py
```

Unter Windows heißt der Befehl `py start.py`. Beim ersten Start legst du ein Passwort fest, danach öffnet
sich http://localhost:8765 im Browser. Die App ist nur von diesem Rechner aus erreichbar und gleicht
Garmin ab, solange sie läuft. Verpasste Tage holt sie beim nächsten Start nach.
Beim ersten Abgleich kommen zuerst alle Einheiten aus zwei Jahren, danach die Tageswerte (Schlaf, HRV,
Ruhepuls). Dafür sind je Tag drei Abfragen nötig, das dauert rund eine Stunde.

Daten, Passwort und Schlüssel liegen im Ordner `SportMonitor` im Benutzerverzeichnis. Für ein Backup
genügt es, ihn bei beendeter App zu kopieren. Ein vergessenes Passwort steht dort in `einstellungen.json`.

## Ausprobieren mit Beispieldaten

```bash
python3 -m venv .venv && .venv/bin/pip install -r requirements-dev.txt
```

```bash
DEMO=1 COOKIE_SECURE=0 APP_PASSWORD=demo-passwort SECRET_KEY=$(openssl rand -hex 32) \
  .venv/bin/uvicorn app.main:create_app --factory
```

Danach http://localhost:8000 öffnen. Ohne `DEMO=1` startet die App leer für echte Daten.

## Alternativ in die Cloud (Fly.io)

Jeder Anbieter mit Docker, HTTPS und dauerhaftem Volume funktioniert. Für Fly.io übernimmt GitHub
die Arbeit: Der von Hand gestartete Workflow `.github/workflows/deploy.yml` testet und ruft `deploy.sh` auf. Das
legt App, Volume (3 GB, Frankfurt) und `SECRET_KEY` beim ersten Mal an und liefert aus. Nötig sind zwei
Secrets im Repository unter Settings, Secrets and variables, Actions:

- `FLY_API_TOKEN`: Token der Organisation aus dem Fly-Dashboard (Organisation wählen, dann Tokens)
- `APP_PASSWORD`: Passwort für die Anmeldung, mindestens 10 Zeichen

Die Adresse steht danach in der Zusammenfassung des Laufs. Die Repository-Variablen `FLY_APP` und
`FLY_ORG` ändern Name und Organisation. Ein neues Passwort gilt ab dem nächsten Lauf.

Es darf nur eine Instanz laufen, weil SQLite auf dem Volume liegt. Wird `SECRET_KEY` geändert,
muss Garmin neu verbunden werden. Für Backups die Volume-Snapshots des Anbieters nutzen.

## Datenquellen verbinden

**Garmin:** im Bereich "Daten" anmelden, auch mit MFA. Das Passwort wird nicht gespeichert, die
Tokens liegen verschlüsselt in der Datenbank. Zuerst kommen die letzten 14 Tage, dann rückwärts
zwei Jahre (für den Jahresvergleich, einstellbar über `BACKFILL_DAYS`). Garmin vergibt die offizielle API nur an Firmen, deshalb läuft der Zugang über die
inoffizielle Bibliothek `garminconnect`. Bricht er nach einer Änderung bei Garmin ab, hilft meist
eine neuere Version in `requirements.txt`.

**Apple Health:** hat keine Web-API. Die Historie kommt über den Export aus der Health-App
(ZIP hochladen), laufende Daten schickt die iPhone-App Health Auto Export an `/api/ingest/apple`.
URL und Token stehen im Bereich "Daten".

Liefern beide Quellen denselben Wert, zählt Garmin. Überlappende Einheiten zählen einmal.

## So wird gerechnet

| KPI | Berechnung |
|---|---|
| Trainingslast | 100 = eine Stunde an der Schwelle. Rad: Dauer × (NP/FTP)². Lauf: Dauer × (Tempo/Schwellentempo)². Schwimmen: Dauer × (Tempo/CSS)³. Sonst Puls (Banister-TRIMP), ohne Puls ein grober Stundensatz |
| Fitness, Ermüdung, Form | CTL über 42 Tage, ATL über 7 Tage, TSB = CTL minus ATL vom Vortag |
| ACWR | Last der letzten 7 Tage geteilt durch den Wochenschnitt aus 28 Tagen |
| Monotonie, Strain | Mittel durch Streuung der 7 Tage, Wochenlast × Monotonie |
| Recovery-Score | HRV 40 %, Schlaf 35 %, Ruhepuls 25 %. HRV und Ruhepuls gegen die eigene 60-Tage-Basis (50 = normal). Ab 60 bereit für harte Einheiten, unter 35 Erholung |
| Sinnvolle Last heute | Spanne, in der ACWR zwischen 0,8 und 1,3 bleibt. Unter 60 Recovery sinkt die Obergrenze auf 60 %, unter 35 auf höchstens 25 |
| Formplaner | dieselbe CTL- und ATL-Rechnung, 14 Tage mit geplanter Last fortgeschrieben |
| Was deine Erholung bewegt | HRV und Ruhepuls an Tagen mit viel gegen wenig Schlaf, Vortageslast und nach Einschlafzeit, 180 Tage. Angezeigt nur bei klarem Unterschied (t ≥ 3), kein Beweis für eine Ursache |
| Frühwarnung | HRV-Schnitt mindestens 3 Tage unter dem Normalbereich, Ruhepuls 3 Schläge über der Basis, ACWR über 1,3, Form unter −30, Monotonie über 2, drei kurze Nächte, Effizienz lockerer Einheiten ±4 % gegen die sechs Wochen davor, neue Jahresbestleistung über 5 oder 20 Minuten |
| Weg zum Ziel | Phasen rückwärts vom Renntag (Tapering 2 bis 3 Wochen, Wettkampfphase 6, Aufbau 8, davor Grundlage). Die Last steigt linear, höchstens 5 % der heutigen Last pro Woche, jede vierte Woche ist leichter |
| Gewohnheiten | HRV am Morgen nach Tagen mit gegen ohne Haken, ab je 15 Tagen und nur bei klarem Unterschied |
| Verlauf einer Einheit | Rad und Laufen von Garmin, auf höchstens 500 Punkte gemittelt. Zonen ab 60, 70, 80 und 90 % des Maximalpulses |
| Vorhersage für morgen | Lineare Regression aus Last, Schlaf, heutigem Wert und 28-Tage-Schnitt über höchstens ein Jahr, ab 80 Tagen. Geprüft an den jüngsten 25 % der Tage. Ist sie nicht mindestens 5 % genauer als der 28-Tage-Schnitt, erscheint sie nicht. Die Spanne deckt gut zwei Drittel der Prüftage ab |
| Zusammenhänge | Korrelation über ein Jahr, ab 30 Tagen. Weil sich Nachbartage ähneln, zählt nur die wirksame Anzahl. "Deutlich" heißt Prüfgröße ab 3,2, weil rund 40 Paare gleichzeitig geprüft werden |
| Rennen gegen dich selbst | Zeitabstand bei gleicher Distanz zu einer früheren Einheit mit ±15 % Länge |
| Zielzeiten | Riegel-Formel, Schwellenpace gilt als Tempo für eine Stunde |
| HRV-Normalbereich | 60-Tage-Mittel ± halbe Standardabweichung, logarithmiert |
| Schlafdefizit | fehlende Stunden der letzten 14 Tage |
| Aerobe Entkopplung | Leistung oder Tempo pro Herzschlag, erste gegen zweite Hälfte, ab 40 Minuten |
| 1RM | Epley, nur Sätze bis 12 Wiederholungen |

Garmin misst HRV als rMSSD, Apple als SDNN. Die Werte sind nicht vergleichbar und werden nie
gemischt, es zählt das Maß mit mehr Nächten. Ohne eingetragene Schwellen werden Maximal- und
Schwellenpuls aus deinen Einheiten geschätzt.

Die Hinweise sind eine Orientierung fürs Training und keine medizinische Beratung.

## Tests

```bash
.venv/bin/python -m pytest
node --test tests/*.test.mjs
```

Die Schrift Archivo liegt bei und steht unter der SIL Open Font License (`app/static/archivo-LICENSE.txt`).
