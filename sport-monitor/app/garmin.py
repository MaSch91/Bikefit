"""Garmin Connect über die inoffizielle Bibliothek `garminconnect`.

Garmin vergibt die offizielle API nur an Firmen. Das Passwort wird einmalig für die
Anmeldung benutzt und nie gespeichert, abgelegt werden nur verschlüsselte Tokens.
"""
import base64
import hashlib
import json
import logging
import threading
import time
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from cryptography.fernet import Fernet, InvalidToken
from garminconnect import (Garmin, GarminConnectAuthenticationError, GarminConnectConnectionError,
                           GarminConnectTooManyRequestsError, parse_activity_detail_metrics)
from garminconnect.exceptions import GarminConnectNotFoundError

from .apple import bedtime
from .metrics import decoupling, downsample, one_rep_max

log = logging.getLogger("sport.garmin")
SOURCE = "garmin"
CHUNK_DAYS = 28
DETAILS_PER_RUN = 40
HISTORY_DAYS = 180
RETRY_AFTER = 20 * 60
MAX_TRIES = 3
PAUSE = 0.4

MUSCLES = {
    "BENCH_PRESS": "Brust", "FLYE": "Brust", "PUSH_UP": "Brust",
    "ROW": "Rücken", "PULL_UP": "Rücken", "DEADLIFT": "Rücken", "HYPEREXTENSION": "Rücken",
    "SHRUG": "Rücken",
    "SQUAT": "Beine", "LUNGE": "Beine", "LEG_CURL": "Beine", "LEG_RAISE": "Rumpf",
    "CALF_RAISE": "Beine", "HIP_RAISE": "Beine", "HIP_STABILITY": "Beine", "HIP_SWING": "Beine",
    "SHOULDER_PRESS": "Schultern", "LATERAL_RAISE": "Schultern", "SHOULDER_STABILITY": "Schultern",
    "CURL": "Arme", "TRICEPS_EXTENSION": "Arme",
    "PLANK": "Rumpf", "CRUNCH": "Rumpf", "SIT_UP": "Rumpf", "CORE": "Rumpf", "CHOP": "Rumpf",
}


class GarminSync:
    def __init__(self, db, cfg, client_factory=Garmin):
        self.db, self.cfg, self.factory = db, cfg, client_factory
        key = hashlib.sha256(b"garmin-tokens:" + cfg.secret_key.encode()).digest()
        self.fernet = Fernet(base64.urlsafe_b64encode(key))
        self.lock = threading.Lock()
        self.pending = None
        self.running = False
        self.skipped = set()
        self.last_run = 0

    # ---------- Anmeldung ----------

    def connect(self, email, password):
        """Gibt True zurück, wenn Garmin noch einen MFA-Code verlangt."""
        client = self.factory(email, password, return_on_mfa=True)
        status, state = client.login()
        if status == "needs_mfa":
            self.pending = (client, state, time.time())
            return True
        self._connected(client)
        return False

    def confirm(self, code):
        if not self.pending or time.time() - self.pending[2] > 600:
            self.pending = None
            raise GarminConnectAuthenticationError("Anmeldung abgelaufen")
        client, state, _ = self.pending
        client.resume_login(state, code)
        self.pending = None
        self._connected(client)

    def _connected(self, client):
        self._save_tokens(client)
        self._status(error=None, needs_login=False)

    def disconnect(self):
        self.pending = None
        for key in ("garmin_tokens", "garmin_status", "garmin_backfill", "garmin_history", "garmin_missed"):
            self.db.delete(key)

    def _save_tokens(self, client):
        self.db.set("garmin_tokens", self.fernet.encrypt(client.client.dumps().encode()).decode())

    def _client(self):
        blob = self.db.get("garmin_tokens")
        if not blob:
            return None
        try:
            tokens = self.fernet.decrypt(blob.encode()).decode()
        except InvalidToken:
            raise GarminConnectAuthenticationError("SECRET_KEY wurde geändert") from None
        client = self.factory()
        client.login(tokens)
        self._save_tokens(client)
        return client

    # ---------- Status ----------

    def _status(self, **change):
        self.db.set("garmin_status", {**self.db.get("garmin_status", {}), **change})

    def status(self):
        st = self.db.get("garmin_status", {})
        return {"connected": bool(self.db.get("garmin_tokens")), "running": self.running,
                "mfa_pending": self.pending is not None, "last_sync": st.get("last_sync"),
                "error": st.get("error"), "needs_login": st.get("needs_login", False),
                "skipped": st.get("skipped", []),
                "backfill_until": self.db.get("garmin_backfill"),
                "backfill_goal": (self._today() - timedelta(days=self.cfg.backfill_days)).isoformat()}

    def _today(self):
        return datetime.now(ZoneInfo(self.cfg.timezone)).date()

    # ---------- Abgleich ----------

    def due(self):
        """Nach einem Fehler geht es bald weiter, sonst im normalen Takt."""
        st = self.db.get("garmin_status", {})
        soon = st.get("error") and not st.get("needs_login")
        return time.time() - self.last_run >= (RETRY_AFTER if soon else self.cfg.sync_hours * 3600)

    def sync(self):
        """Holt zuerst alle Einheiten, dann die Tageswerte der letzten Tage und zuletzt deren Historie."""
        if not self.lock.acquire(blocking=False):
            return False
        self.running = True
        self.skipped = set()
        self.failed_days = 0
        client = None
        try:
            client = self._client()
            if client is None:
                return False
            today = self._today()
            last = (self.db.get("garmin_status") or {}).get("last_day")
            start = date.fromisoformat(last) - timedelta(days=2) if last else today - timedelta(days=13)
            goal = today - timedelta(days=self.cfg.backfill_days)
            if not last:
                self.db.set("garmin_backfill", start.isoformat())
            self._history(client, goal, today)
            for a, b in chunks(max(start, goal), today):
                self._activities(client, a, b)
                self._range(client, a, b)
            self._profile(client)
            self._details(client)
            self._status(last_sync=now_iso(), last_day=today.isoformat(), error=None, needs_login=False)
            self._backfill(client, goal)
            self._retry_missed(client)
            self._details(client)
            return True
        except GarminConnectAuthenticationError:
            self._status(error="Garmin verlangt eine neue Anmeldung.", needs_login=True)
        except GarminConnectTooManyRequestsError:
            self._status(error="Garmin hat die Abfragen gedrosselt. Der nächste Lauf macht dort weiter.")
        except GarminConnectConnectionError as e:
            log.warning("Garmin nicht erreichbar: %s", e)
            self._status(error="Garmin war nicht erreichbar. Der nächste Lauf versucht es erneut.")
        except Exception:
            log.exception("Garmin-Abgleich fehlgeschlagen")
            self._status(error="Abgleich fehlgeschlagen. Details stehen im Server-Log.")
        finally:
            try:
                if client is not None and self.db.get("garmin_tokens"):
                    self._status(skipped=sorted(self.skipped))
                if client is not None and self.db.get("garmin_tokens"):
                    # Garmin tauscht das Refresh-Token aus, das neue muss gesichert werden.
                    self._save_tokens(client)
            finally:
                self.running = False
                self.last_run = time.time()
                self.lock.release()
        return False

    def _backfill(self, client, goal):
        while True:
            done = date.fromisoformat(self.db.get("garmin_backfill"))
            if done <= goal or not self.db.get("garmin_tokens"):
                return
            start = max(goal, done - timedelta(days=CHUNK_DAYS))
            self._range(client, start, done - timedelta(days=1))
            if not self.db.get("garmin_tokens"):
                return  # zwischendurch getrennt
            self.db.set("garmin_backfill", start.isoformat())
            self._save_tokens(client)

    def _call(self, fn, *args):
        time.sleep(PAUSE)
        try:
            return fn(*args)
        except GarminConnectNotFoundError:
            return None

    def _optional(self, label, fn, *args):
        """Für Werte, die nicht jedes Gerät liefert. Ein Fehler wird gemeldet, bricht aber nichts ab."""
        try:
            return self._call(fn, *args)
        except GarminConnectConnectionError as e:
            log.warning("%s nicht abrufbar: %s", label, e)
            self.skipped.add(label)
            return None

    def _parsed(self, label, parser, *args):
        """Eine Antwort in unerwarteter Form darf nicht den ganzen Abgleich stoppen."""
        try:
            return parser(*args)
        except (AttributeError, KeyError, TypeError, ValueError):
            log.exception("%s nicht lesbar", label)
            self.skipped.add(label)
            return None

    def _activities(self, client, start, end):
        for raw in self._call(client.get_activities_by_date, start.isoformat(), end.isoformat()) or []:
            item = self._parsed("Einzelne Einheiten", parse_activity, raw)
            if item:
                self.db.put_activity(SOURCE, item)

    def _history(self, client, goal, today):
        """Einheiten kommen in wenigen Abfragen, Tageswerte brauchen drei je Tag. Deshalb zuerst die Einheiten."""
        end = date.fromisoformat(self.db.get("garmin_history") or today.isoformat())
        while end > goal and self.db.get("garmin_tokens"):
            start = max(goal, end - timedelta(days=HISTORY_DAYS))
            self._activities(client, start, end)
            if not self.db.get("garmin_tokens"):
                return
            self.db.set("garmin_history", start.isoformat())
            end = start

    def _range(self, client, start, end):
        a, b = start.isoformat(), end.isoformat()
        for label, fn, parser in (("Gewicht", client.get_body_composition, parse_body),
                                  ("VO2max", client.get_max_metrics_range, parse_vo2),
                                  ("Trainingsbereitschaft", client.get_training_readiness_range, parse_readiness)):
            self.db.put_daily(SOURCE, self._parsed(label, parser, self._optional(label, fn, a, b)) or [])
        day = end
        while day >= start:
            self._day(client, day.isoformat())
            day -= timedelta(days=1)

    def _day(self, client, iso):
        """Ein Fehler betrifft nur den einzelnen Wert. Erst drei Tage ganz ohne Antwort gelten als Ausfall."""
        got, failed, last = [], 0, None
        for label, fn in (("Tageswerte", client.get_user_summary), ("Schlaf", client.get_sleep_data),
                          ("HRV", client.get_hrv_data)):
            try:
                got.append(self._call(fn, iso))
            except GarminConnectConnectionError as e:
                got.append(None)
                failed, last = failed + 1, e
                if "No data received" not in str(e):  # so meldet die Bibliothek einen Tag ohne Werte
                    log.warning("%s am %s nicht abrufbar: %s", label, iso, e)
                    self.skipped.add(f"{label} einzelner Tage")
                    self._miss(iso)
        self.db.put_daily(SOURCE, self._parsed("Einzelne Tage", parse_day, iso, *got) or [])
        self.failed_days = self.failed_days + 1 if failed == 3 else 0
        if self.failed_days >= 3:
            raise last

    def _miss(self, iso):
        self.db.set("garmin_missed", {iso: 0, **self.db.get("garmin_missed", {})})

    def _retry_missed(self, client):
        for iso, tries in sorted(self.db.get("garmin_missed", {}).items(), reverse=True):
            missed = self.db.get("garmin_missed", {})
            missed.pop(iso, None)
            self.db.set("garmin_missed", missed)
            self._day(client, iso)
            missed = self.db.get("garmin_missed", {})
            if iso in missed:
                missed[iso] = tries + 1
                if missed[iso] >= MAX_TRIES:
                    del missed[iso]
                self.db.set("garmin_missed", missed)

    def _profile(self, client):
        """Übernimmt FTP und Schwellenpuls von Garmin, solange nichts von Hand eingetragen ist."""
        if any(t["origin"] == "manuell" for t in self.db.thresholds()):
            return
        ftp = self._optional("FTP", client.get_cycling_ftp)
        ftp = ftp[0] if isinstance(ftp, list) and ftp else ftp
        ftp = ftp.get("functionalThresholdPower") if isinstance(ftp, dict) else None
        lt = self._optional("Schwellenpuls", client.get_lactate_threshold) or {}
        lthr = (lt.get("speed_and_heart_rate") or {}).get("heartRate")
        known = self.db.thresholds()
        if (ftp or lthr) and not (known and (known[-1]["ftp"], known[-1]["lthr"]) == (ftp, lthr)):
            with self.db.conn() as c:
                c.execute("""INSERT OR REPLACE INTO thresholds(valid_from,ftp,lthr,origin)
                             VALUES(?,?,?,'Garmin')""", (self._today().isoformat(), ftp, lthr))

    def _details(self, client):
        """Lädt Verlaufsdaten und Kraftsätze nach, neueste zuerst und je Lauf begrenzt."""
        with self.db.conn() as c:
            rows = c.execute("""SELECT a.ext_id, sport, duration FROM activities a
                LEFT JOIN streams s ON s.source=a.source AND s.ext_id=a.ext_id
                WHERE a.source='garmin' AND ((sport='strength' AND detail IS NULL)
                  OR (sport IN ('ride','run') AND s.ext_id IS NULL))
                ORDER BY start_utc DESC LIMIT ?""", (DETAILS_PER_RUN,)).fetchall()
        for r in rows:
            if r["sport"] == "strength":
                raw = self._optional("Kraftsätze", client.get_activity_exercise_sets, r["ext_id"])
                parsed = self._parsed("Kraftsätze", parse_sets, raw)
                parsed = parsed and (parsed, None)
            else:
                raw = self._optional("Verlaufsdaten", client.get_activity_details, r["ext_id"], 2000, 0)
                parsed = self._parsed("Verlaufsdaten", parse_streams, raw, r["sport"], r["duration"])
            if raw is None:
                continue  # beim nächsten Lauf erneut versuchen
            # Unlesbares gilt als erledigt, sonst blockiert es bei jedem Lauf den Platz anderer Einheiten.
            detail, stream = parsed or ({}, {})
            self._store_detail(r["ext_id"], detail)
            if r["sport"] != "strength":
                self.db.put_stream(SOURCE, r["ext_id"], stream)

    def _store_detail(self, ext_id, detail):
        with self.db.conn() as c:
            c.execute("UPDATE activities SET detail=? WHERE source='garmin' AND ext_id=?",
                      (json.dumps(detail), ext_id))


# ---------- Umwandlung der Antworten ----------

def now_iso():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def chunks(start, end):
    while start <= end:
        stop = min(end, start + timedelta(days=CHUNK_DAYS - 1))
        yield start, stop
        start = stop + timedelta(days=1)


def sport_of(key):
    key = key or ""
    if "swimrun" in key or "multi" in key:
        return "other"
    if "swim" in key:
        return "swim"
    if any(w in key for w in ("cycling", "biking", "ride", "bmx")):
        return "ride"
    if "running" in key or key == "ultra_run":
        return "run"
    return "strength" if "strength" in key else "other"


def parse_activity(a):
    if not a.get("activityId") or not a.get("startTimeGMT") or not a.get("duration"):
        return None
    start = datetime.fromisoformat(a["startTimeGMT"][:19]).replace(tzinfo=timezone.utc)
    zones = [a.get(f"hrTimeInZone_{i}") for i in range(1, 6)]
    curve = {s: a.get(f"maxAvgPower_{s}") for s in (5, 30, 60, 300, 1200, 3600)}
    d = {
        "distance": a.get("distance") or None, "moving": a.get("movingDuration") or None,
        "avg_hr": a.get("averageHR"), "max_hr": a.get("maxHR"),
        "np": a.get("normPower"), "avg_power": a.get("avgPower"), "max_power": a.get("maxPower"),
        "gap_speed": a.get("avgGradeAdjustedSpeed"), "elevation": a.get("elevationGain"),
        "calories": a.get("calories"),
        "cadence": a.get("averageRunningCadenceInStepsPerMinute")
        or a.get("averageBikingCadenceInRevPerMinute"),
        "swolf": a.get("averageSwolf"), "te": a.get("aerobicTrainingEffect"),
        "te_anaerobic": a.get("anaerobicTrainingEffect"),
        "zones": [z or 0 for z in zones] if any(zones) else None,
        "curve": {k: v for k, v in curve.items() if v} or None,
    }
    return {"ext_id": str(a["activityId"]), "start_utc": start.timestamp(),
            "start_local": (a.get("startTimeLocal") or a["startTimeGMT"])[:19].replace(" ", "T"),
            "sport": sport_of((a.get("activityType") or {}).get("typeKey")),
            "name": a.get("activityName"), "duration": float(a["duration"]),
            "data": {k: v for k, v in d.items() if v is not None}}


def parse_day(day, summary, sleep, hrv):
    s, rows = summary or {}, {}
    rows["rhr"] = s.get("restingHeartRate")
    rows["steps"] = s.get("totalSteps")
    rows["active_kcal"] = s.get("activeKilocalories")
    stress = s.get("averageStressLevel")
    rows["stress"] = stress if stress is not None and stress >= 0 else None
    rows["body_battery"] = s.get("bodyBatteryHighestValue")
    dto = (sleep or {}).get("dailySleepDTO") or {}
    if dto.get("sleepTimeSeconds"):
        rows["sleep_h"] = dto["sleepTimeSeconds"] / 3600
        for key, field in (("deep", "deep"), ("light", "light"), ("rem", "rem"), ("awake", "awake")):
            v = dto.get(f"{field}SleepSeconds")
            rows[f"sleep_{key}_h"] = v / 3600 if v is not None else None
        rows["sleep_score"] = ((dto.get("sleepScores") or {}).get("overall") or {}).get("value")
        rows["respiration"] = dto.get("averageRespirationValue")
        rows["spo2"] = dto.get("avgSpO2") or dto.get("averageSpO2Value")
        if dto.get("sleepStartTimestampLocal"):
            # Garmin verpackt die Ortszeit, als wäre sie UTC.
            rows["bedtime"] = bedtime(datetime.fromtimestamp(dto["sleepStartTimestampLocal"] / 1000,
                                                             timezone.utc))
    rows["hrv_rmssd"] = ((hrv or {}).get("hrvSummary") or {}).get("lastNightAvg")
    return [(day, k, v) for k, v in rows.items() if v is not None]


def parse_body(raw):
    rows = []
    for w in (raw or {}).get("dateWeightList") or []:
        if w.get("calendarDate") and w.get("weight"):
            rows.append((w["calendarDate"], "weight", w["weight"] / 1000))
            rows.append((w["calendarDate"], "body_fat", w.get("bodyFat")))
    return rows


def parse_vo2(raw):
    rows = []
    for entry in raw if isinstance(raw, list) else [raw] if raw else []:
        for key, metric in (("generic", "vo2max_run"), ("cycling", "vo2max_ride")):
            v = entry.get(key) or {}
            if v.get("calendarDate"):
                rows.append((v["calendarDate"], metric, v.get("vo2MaxPreciseValue") or v.get("vo2MaxValue")))
    return rows


def parse_readiness(raw):
    """Je Tag zählt der früheste Wert, also der nach dem Aufwachen."""
    first = {}
    for r in raw if isinstance(raw, list) else [raw] if raw else []:
        day, score = r.get("calendarDate"), r.get("score")
        if day and score is not None:
            stamp = r.get("timestamp") or ""
            if day not in first or stamp < first[day][0]:
                first[day] = (stamp, score)
    return [(day, "readiness", score) for day, (_, score) in first.items()]


STREAMS = {"t": ("sumElapsedDuration", "sumDuration"), "dist": ("sumDistance",), "hr": ("directHeartRate",),
           "power": ("directPower",), "speed": ("directSpeed",), "elevation": ("directElevation",),
           "cadence": ("directBikeCadence", "directDoubleCadence")}


def parse_streams(raw, sport, duration):
    """Gibt (abgeleitete Werte, verkleinerte Verläufe) zurück."""
    pts = parse_activity_detail_metrics(raw or {})
    out_key = "directPower" if sport == "ride" else "directSpeed"
    # Unter 40 Minuten sagt die Entkopplung wenig aus.
    value = decoupling([(p.get(out_key), p.get("directHeartRate")) for p in pts]) if duration >= 2400 else None
    series = {name: [next((p[k] for k in keys if p.get(k) is not None), None) for p in pts]
              for name, keys in STREAMS.items()}
    stream = downsample(series)
    return {"decoupling": value}, stream if "t" in stream else {}


def parse_sets(raw):
    """Garmin liefert Gewichte in Gramm."""
    lifts = {}
    for s in (raw or {}).get("exerciseSets") or []:
        reps = s.get("repetitionCount")
        if s.get("setType") != "ACTIVE" or not reps:
            continue
        guess = max(s.get("exercises") or [{}], key=lambda e: e.get("probability") or 0)
        category = guess.get("category") or "UNKNOWN"
        name = guess.get("name") or category
        kg = max(0, s.get("weight") or 0) / 1000
        e = lifts.setdefault(name, {"name": name.replace("_", " ").capitalize(),
                                    "muscle": MUSCLES.get(category, "Sonstige"),
                                    "sets": 0, "reps": 0, "volume": 0, "e1rm": None})
        e["sets"] += 1
        e["reps"] += reps
        e["volume"] += kg * reps
        e["e1rm"] = max(filter(None, (e["e1rm"], one_rep_max(kg, reps))), default=None)
    return {"lifts": list(lifts.values())}
