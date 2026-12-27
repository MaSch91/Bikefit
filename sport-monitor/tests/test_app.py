import json
import time
import zipfile
from datetime import date, datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient
from garminconnect import GarminConnectConnectionError, GarminConnectTooManyRequestsError

from app import alerts, analysis, apple, garmin, metrics as m
from app.config import Config
from app.db import DB
from app.main import create_app

PW = "ein-langes-passwort"
TH = {"ftp": 250, "lthr": 165, "max_hr": 188, "run_pace": 270, "swim_css": 105, "estimated": []}


@pytest.fixture
def cfg(tmp_path):
    return Config(password=PW, secret_key="k" * 32, data_dir=tmp_path, timezone="Europe/Berlin",
                  cookie_secure=False, backfill_days=40)


@pytest.fixture
def db(cfg):
    return DB(cfg.db_path)


# ---------- Formeln ----------

def test_one_hour_at_threshold_is_100_in_every_sport():
    assert m.session_load("ride", 3600, {"np": 250}, TH)[0] == pytest.approx(100)
    assert m.session_load("run", 3600, {"distance": 3600 / 270 * 1000}, TH)[0] == pytest.approx(100)
    assert m.session_load("swim", 3600, {"distance": 3600 / 105 * 100}, TH)[0] == pytest.approx(100)
    assert m.session_load("other", 3600, {"avg_hr": 165}, TH, 50)[0] == pytest.approx(100)


def test_load_falls_back_and_names_method():
    none = dict.fromkeys(TH)
    assert m.session_load("ride", 3600, {"avg_hr": 140}, TH, 50)[1] == "Puls"
    assert m.session_load("strength", 1800, {}, none)[:2] == (20, "Dauer (grob)")


def test_fitness_reaches_constant_load_and_form_uses_previous_day():
    loads = {(date(2025, 1, 1) + timedelta(days=i)).isoformat(): 50 for i in range(365)}
    s = m.fitness_series(loads, "2025-01-01", "2025-12-31")
    assert s[-1]["ctl"] == pytest.approx(50, abs=.1)
    assert s[-1]["acwr"] == pytest.approx(1)
    assert s[1]["form"] == pytest.approx(50 / 42 - 50 / 7)


def test_recovery_needs_baseline_and_reacts():
    days = list(m.day_range("2025-01-01", "2025-02-28"))
    daily = {d: {"hrv_rmssd": 50 + i % 5, "rhr": 50 + i % 3, "sleep_h": 8} for i, d in enumerate(days)}
    daily[days[-1]] = {"hrv_rmssd": 30, "rhr": 60, "sleep_h": 5}
    rows, kind = m.recovery_series(days, daily)
    assert kind == "hrv_rmssd"
    assert rows[5]["score"] is None
    assert rows[-2]["score"] > 50 > 30 > rows[-1]["score"]


def test_hrv_measures_are_not_mixed():
    days = list(m.day_range("2025-01-01", "2025-01-30"))
    daily = {d: ({"hrv_rmssd": 50} if i < 20 else {"hrv_sdnn": 90}) for i, d in enumerate(days)}
    rows, _ = m.recovery_series(days, daily)
    assert rows[-1]["hrv"] is None


def test_thresholds_change_over_time():
    h = [{"valid_from": "2025-01-01", "ftp": 200}, {"valid_from": "2025-06-01", "ftp": 250}]
    assert [m.thresholds_for(d, h)["ftp"] for d in ("2024-01-01", "2025-03-01", "2025-07-01")] == [200, 200, 250]


def test_small_formulas():
    assert m.one_rep_max(100, 1) == 100
    assert m.one_rep_max(90, 10) == pytest.approx(120)
    assert m.one_rep_max(50, 20) is None
    assert m.decoupling([(200, 140)] * 50 + [(200, 154)] * 50) == pytest.approx(9.09, abs=.01)


# ---------- Apple Health ----------

XML = """<?xml version="1.0"?><!DOCTYPE HealthData [<!ELEMENT HealthData ANY>]>
<HealthData locale="de_DE">
<Record type="HKQuantityTypeIdentifierStepCount" sourceName="Uhr" unit="count" startDate="2025-05-01 10:00:00 +0200" endDate="2025-05-01 10:10:00 +0200" value="4000"/>
<Record type="HKQuantityTypeIdentifierStepCount" sourceName="Uhr" unit="count" startDate="2025-05-01 12:00:00 +0200" endDate="2025-05-01 12:10:00 +0200" value="3000"/>
<Record type="HKQuantityTypeIdentifierStepCount" sourceName="iPhone" unit="count" startDate="2025-05-01 10:00:00 +0200" endDate="2025-05-01 10:10:00 +0200" value="5000"/>
<Record type="HKQuantityTypeIdentifierBodyMass" sourceName="Waage" unit="lb" startDate="2025-05-01 07:00:00 +0200" endDate="2025-05-01 07:00:00 +0200" value="165"/>
<Record type="HKCategoryTypeIdentifierSleepAnalysis" sourceName="Uhr" startDate="2025-04-30 23:00:00 +0200" endDate="2025-05-01 05:00:00 +0200" value="HKCategoryValueSleepAnalysisAsleepCore"/>
<Record type="HKCategoryTypeIdentifierSleepAnalysis" sourceName="Uhr" startDate="2025-05-01 05:00:00 +0200" endDate="2025-05-01 06:30:00 +0200" value="HKCategoryValueSleepAnalysisAsleepDeep"/>
<Record type="HKCategoryTypeIdentifierSleepAnalysis" sourceName="iPhone" startDate="2025-04-30 22:00:00 +0200" endDate="2025-05-01 08:00:00 +0200" value="HKCategoryValueSleepAnalysisAsleepUnspecified"/>
<Workout workoutActivityType="HKWorkoutActivityTypeRunning" duration="30" durationUnit="min" startDate="2025-05-01 18:00:00 +0200" endDate="2025-05-01 18:30:00 +0200">
<WorkoutStatistics type="HKQuantityTypeIdentifierHeartRate" average="150" maximum="170" unit="count/min"/>
<WorkoutStatistics type="HKQuantityTypeIdentifierDistanceWalkingRunning" sum="6" unit="km"/></Workout>
</HealthData>"""


def test_apple_export(db, tmp_path):
    p = tmp_path / "export.zip"
    with zipfile.ZipFile(p, "w") as z:
        z.writestr("apple_health_export/Export.xml", XML)
        z.writestr("apple_health_export/export_cda.xml", "<x/>")
    for _ in range(2):  # zweimal einlesen ändert nichts
        assert apple.import_export(db, p)["workouts"] == 1
    day = db.daily()["2025-05-01"]
    assert day["steps"] == 7000
    assert day["weight"] == pytest.approx(74.84, abs=.01)
    assert day["sleep_h"] == pytest.approx(7.5) and day["sleep_deep_h"] == 1.5 and day["bedtime"] == -1
    act, = db.activities()
    assert (act["sport"], act["data"]["distance"], act["data"]["avg_hr"]) == ("run", 6000, 150)


def test_foreign_xml_is_rejected(db, tmp_path):
    p = tmp_path / "x.xml"
    p.write_text("<foo><Record/></foo>")
    with pytest.raises(apple.BadFile):
        apple.import_export(db, p)


def push(metrics=(), workouts=()):
    return {"data": {"metrics": list(metrics), "workouts": list(workouts)}}


def test_push_with_partial_days_adds_up(db):
    def steps(hour, qty):
        return push([{"name": "step_count", "units": "count", "data": [
            {"date": f"2025-05-01 {hour}:00:00 +0200", "qty": qty, "source": "Uhr"}]}])
    for payload in (steps("08", 1000), steps("09", 500), steps("09", 500)):
        apple.import_push(db, payload)
    assert db.daily()["2025-05-01"]["steps"] == 1500


def test_push_sleep_segments_across_two_pushes(db):
    def seg(a, b, v):
        return push([{"name": "sleep_analysis", "units": "hr", "data": [
            {"startDate": a, "endDate": b, "value": v, "source": "Uhr", "qty": 1}]}])
    apple.import_push(db, seg("2025-04-30 23:30:00 +0200", "2025-05-01 03:30:00 +0200", "Core"))
    apple.import_push(db, seg("2025-05-01 03:30:00 +0200", "2025-05-01 06:30:00 +0200", "REM"))
    assert db.daily()["2025-05-01"]["sleep_h"] == pytest.approx(7)


def test_push_workout_units_and_language(db):
    apple.import_push(db, push(workouts=[{
        "id": "A", "name": "Outdoor Radfahren", "start": "2025-05-01 18:00:00 +0200", "end": "2025-05-01 19:00:00 +0200",
        "duration": 3600, "distance": {"qty": 10, "units": "mi"}, "activeEnergyBurned": {"qty": 4184, "units": "kJ"},
        "heartRateData": [{"Avg": 120}, {"Avg": 160}]}]))
    a, = db.activities()
    assert a["sport"] == "ride"
    assert a["data"]["distance"] == pytest.approx(16093.44)
    assert a["data"]["calories"] == pytest.approx(1000)
    assert a["data"]["avg_hr"] == 140


@pytest.mark.parametrize("name,sport", [
    ("Laufen", "run"), ("Outdoor Run", "run"), ("Indoor Run", "run"), ("Indoor Cycling", "ride"),
    ("Schwimmbad", "swim"), ("Traditional Strength Training", "strength"), ("Krafttraining", "strength"),
    ("HKWorkoutActivityTypeSwimming", "swim"), ("HKWorkoutActivityTypeSwimBikeRun", "other"),
    ("Schlittschuhlaufen", "other"), ("Skilanglauf", "other"), ("Yoga", "other")])
def test_apple_sports(name, sport):
    assert apple.sport_of(name) == sport


# ---------- Zusammenführung ----------

def act(ext, start, duration, sport="run", **data):
    return {"ext_id": ext, "start_utc": start, "start_local": "2025-05-01T18:00:00", "sport": sport,
            "name": "x", "duration": duration, "data": data}


def test_same_session_from_both_sources_counts_once(db):
    db.put_activity("apple", act("a", 1000, 3700))
    db.put_activity("garmin", act("g", 1030, 3600))
    db.put_activity("apple", act("b", 90000, 1800))
    assert [a["ext_id"] for a in db.activities()] == ["g", "b"]


def test_garmin_wins_per_metric(db):
    db.put_daily("garmin", [("2025-05-01", "rhr", 48)])
    db.put_daily("apple", [("2025-05-01", "rhr", 52), ("2025-05-01", "weight", 75)])
    assert db.daily()["2025-05-01"] == {"rhr": 48, "weight": 75}


# ---------- Garmin ----------

class FakeGarmin:
    fail_after = None
    calls = 0
    mfa = False

    def __init__(self, email=None, password=None, return_on_mfa=False):
        self.client = self

    def dumps(self):
        return '{"di_token":"geheim"}'

    def login(self, tokens=None):
        return ("needs_mfa", {"s": 1}) if FakeGarmin.mfa and not tokens else (None, None)

    def resume_login(self, state, code):
        assert (state, code) == ({"s": 1}, "123456")

    def get_activities_by_date(self, a, b):
        return [{"activityId": int(b.replace("-", "")), "activityName": "Kraft", "startTimeGMT": f"{b} 10:00:00",
                 "startTimeLocal": f"{b} 12:00:00", "duration": 3600.0, "averageHR": 120,
                 "activityType": {"typeKey": "strength_training"}}]

    def get_body_composition(self, a, b):
        return {"dateWeightList": [{"calendarDate": b, "weight": 75500.0, "bodyFat": None}]}

    def get_max_metrics_range(self, a, b):
        return [{"generic": {"calendarDate": b, "vo2MaxPreciseValue": 51.2}, "cycling": None}]

    def get_training_readiness_range(self, a, b):
        return [{"calendarDate": b, "timestamp": f"{b}T18", "score": 40}, {"calendarDate": b, "timestamp": f"{b}T06", "score": 80}]

    def get_user_summary(self, d):
        FakeGarmin.calls += 1
        if FakeGarmin.fail_after and FakeGarmin.calls > FakeGarmin.fail_after:
            raise GarminConnectTooManyRequestsError("429")
        return {"restingHeartRate": 48, "averageStressLevel": -1}

    def get_sleep_data(self, d):
        ts = datetime.fromisoformat(d).replace(tzinfo=timezone.utc) - timedelta(minutes=30)
        return {"dailySleepDTO": {"sleepTimeSeconds": 27000, "sleepStartTimestampLocal": ts.timestamp() * 1000}}

    def get_hrv_data(self, d):
        return None

    def get_cycling_ftp(self):
        return {"functionalThresholdPower": 255}

    def get_lactate_threshold(self):
        return {"speed_and_heart_rate": {"heartRate": 168}}

    def get_activity_exercise_sets(self, i):
        return {"exerciseSets": [
            {"setType": "ACTIVE", "repetitionCount": 5, "weight": 100000.0,
             "exercises": [{"category": "SQUAT", "name": "BARBELL_BACK_SQUAT", "probability": 99}]},
            {"setType": "REST"}]}


@pytest.fixture
def fake(monkeypatch):
    monkeypatch.setattr(garmin, "PAUSE", 0)
    FakeGarmin.fail_after, FakeGarmin.calls, FakeGarmin.mfa = None, 0, False
    return FakeGarmin


def test_garmin_sync_and_backfill(db, cfg, fake):
    g = garmin.GarminSync(db, cfg, fake)
    assert g.connect("a@b.c", "pw") is False
    assert "geheim" not in db.get("garmin_tokens")
    assert g.sync() is True
    st = g.status()
    assert st["error"] is None and st["backfill_until"] == st["backfill_goal"]
    assert len(db.daily()) == 41
    today = db.daily()[g._today().isoformat()]
    assert today["readiness"] == 80 and today["weight"] == 75.5 and today["bedtime"] == -0.5
    assert "stress" not in today
    lift = db.activities()[-1]["detail"]["lifts"][0]
    assert lift["muscle"] == "Beine" and lift["volume"] == 500 and lift["e1rm"] == pytest.approx(116.7, abs=.1)
    g.sync()
    assert len(db.thresholds()) == 1 and db.thresholds()[0]["ftp"] == 255


def test_rate_limit_is_reported_and_backfill_resumes(db, cfg, fake):
    g = garmin.GarminSync(db, cfg, fake)
    g.connect("a@b.c", "pw")
    fake.fail_after = 20
    assert g.sync() is False
    assert "gedrosselt" in g.status()["error"] and g.status()["running"] is False
    fake.fail_after = None
    assert g.sync() is True
    assert len(db.daily()) == 41


# ---------- Webserver ----------

@pytest.fixture
def client(cfg, fake):
    return TestClient(create_app(cfg, fake))


def test_everything_needs_login(client):
    assert client.get("/api/health").status_code == 200
    for path in ("/api/dashboard", "/api/state"):
        assert client.get(path).status_code == 401
    assert client.put("/api/apple/export", content=b"x").status_code == 401
    client.cookies.set("session", f"{int(time.time()) + 999}.falsch")
    assert client.get("/api/state").status_code == 401


def test_login_is_limited(client):
    codes = [client.post("/api/login", json={"password": "falsch"}).status_code for _ in range(11)]
    assert codes == [401] * 10 + [429]


def test_flow(client, tmp_path):
    client.post("/api/login", json={"password": PW}).raise_for_status()
    assert client.get("/api/dashboard").json()["empty"] is True
    assert client.post("/api/ingest/apple", json={}).status_code == 401
    head = {"Authorization": "Bearer " + client.get("/api/state").json()["apple"]["token"]}
    assert client.post("/api/ingest/apple", content=b"kaputt", headers=head).status_code == 422
    now = datetime.now().strftime("%Y-%m-%d")
    body = push([{"name": "resting_heart_rate", "units": "count/min", "data": [{"date": f"{now} 07:00:00 +0200", "qty": 50}]}])
    assert client.post("/api/ingest/apple", json=body, headers=head).json()["samples"] == 1
    assert client.get("/api/dashboard").json()["empty"] is False
    assert client.post("/api/thresholds", json={"valid_from": "2025-01-01"}).status_code == 422
    assert client.post("/api/thresholds", json={"valid_from": "2025-01-01", "ftp": 250}).status_code == 200


def test_upload(client, tmp_path):
    client.post("/api/login", json={"password": PW})
    for content, ok in ((XML.encode(), True), (b"kein xml", False)):
        client.put("/api/apple/export", content=content).raise_for_status()
        for _ in range(50):
            st = client.get("/api/state").json()["apple"]["import"]
            if not st["running"]:
                break
            time.sleep(.05)
        assert bool(st["result"]) is ok and bool(st["error"]) is not ok
    assert not list(tmp_path.glob("*.upload"))


def test_mfa(client, fake):
    fake.mfa = True
    client.post("/api/login", json={"password": PW})
    assert client.post("/api/garmin/connect", json={"email": "a@b.c", "password": "x"}).json() == {"mfa": True}
    assert client.post("/api/garmin/mfa", json={"code": "123456"}).status_code == 200


def test_demo_dashboard_is_complete(cfg):
    from app import demo
    db = DB(cfg.data_dir / "d.db")
    today = date(2026, 1, 15)
    demo.seed(db, today)
    d = analysis.dashboard(db, today)
    json.dumps(d, allow_nan=False)
    assert len(d["days"]) == 430 and d["days"][-1]["date"] == "2026-01-15"
    assert 20 < d["days"][-1]["ctl"] < 120
    assert d["target"][0] <= d["target"][1]
    assert all(r["advice"] in d["advice"] for r in d["days"])
    assert any(i["factor"] == "sleep" and i["target"] == "hrv" and i["diff"] > 0 for i in d["insights"])
    ride = next(a for a in d["activities"] if a["sport"] == "ride")
    assert sum(ride["zones"]) == pytest.approx(1, abs=.01)


def test_load_target_keeps_ratio_and_respects_recovery():
    low, high = m.load_target([50] * 40, 70)
    assert (300 + low) / ((27 * 50 + low) / 4) == pytest.approx(0.8) or low == 0
    assert high == 75  # 1,5-facher Höchstwert des Monats
    assert m.load_target([50] * 40, 30)[1] == 25
    assert m.load_target([50] * 10, 70) is None


def test_insights_ignore_noise():
    assert m.group_difference([(i % 2, 50 + i % 7) for i in range(100)], 1) is None
    assert m.group_difference([(i % 2, 50 + 5 * (i % 2) + i % 3) for i in range(100)], 1)["diff"] == pytest.approx(5, abs=.2)


# ---------- Frühwarnung, Ziel, Gewohnheiten, Verläufe ----------

def day_row(i, **change):
    row = {"date": (date(2026, 1, 1) + timedelta(days=i)).isoformat(), "hrv7": 55, "hrv_low": 50, "rhr": 48,
           "rhr_base": 48, "acwr": 1.0, "form": 0, "monotony": 1.2, "sleep_h": 7.8}
    return {**row, **change}


def test_alerts_only_when_something_is_off():
    calm = [day_row(i) for i in range(20)]
    assert alerts.find(calm, [], 8) == []
    two = calm[:18] + [day_row(i, hrv7=48) for i in (18, 19)]
    assert alerts.find(two, [], 8) == []
    three = calm[:17] + [day_row(i, hrv7=48) for i in (17, 18, 19)]
    assert [a["title"] for a in alerts.find(three, [], 8)] == ["HRV seit 3 Tagen niedrig"]
    both = calm[:17] + [day_row(i, hrv7=48, rhr=52, sleep_h=6) for i in (17, 18, 19)]
    found = alerts.find(both, [], 8)
    assert [a["level"] for a in found] == ["warn", "watch"] and "Infekt" in found[0]["text"]
    assert "2:00 h" in found[1]["text"]


def test_easy_drift_ignores_hard_sessions():
    today = date(2026, 3, 1)

    def run(ago, ef, factor=.8):
        return {"date": (today - timedelta(days=ago)).isoformat(), "sport": "run", "ef": ef, "factor": factor, "curve": None}
    old = [run(d, 1.40) for d in range(20, 50, 5)]
    assert alerts.easy_drift(old + [run(2, 1.3), run(5, 1.3)], "run", today) is None
    new = [run(2, 1.3), run(5, 1.3), run(8, 1.3), run(3, 1.9, .98)]
    assert alerts.easy_drift(old + new, "run", today) == pytest.approx(-7.14, abs=.01)


def test_goal_and_habits(client):
    client.post("/api/login", json={"password": PW})
    goal = {"name": "Marathon", "date": "2027-04-25", "sport": "run", "km": 42.195, "target_s": 12000}
    assert client.post("/api/goal", json=goal).status_code == 200
    assert client.post("/api/goal", json={**goal, "sport": "golf"}).status_code == 422
    assert client.post("/api/habits", json={"names": ["Dehnen", " Dehnen ", "Lesen"]}).status_code == 200
    assert client.post("/api/habits", json={"names": ["x"] * 7}).status_code == 422
    tick = {"date": "2026-01-02", "habit": "Dehnen", "done": True}
    assert client.post("/api/habits/tick", json=tick).status_code == 200
    assert client.post("/api/habits/tick", json={**tick, "habit": "Fremd"}).status_code == 404
    db = client.app.state.db
    assert db.get("habits") == ["Dehnen", "Lesen"] and db.get("goal")["target_s"] == 12000
    assert db.habit_log() == {"2026-01-02": ["Dehnen"]}
    client.post("/api/habits/tick", json={**tick, "done": False})
    assert db.habit_log() == {}
    assert client.delete("/api/goal").status_code == 200 and db.get("goal") is None


def test_streams_are_reduced_and_served(client):
    keys = ["directHeartRate", "directSpeed", "sumElapsedDuration", "sumDistance", "directDoubleCadence"]
    raw = {"metricDescriptors": [{"key": k, "metricsIndex": i} for i, k in enumerate(keys)],
           "activityDetailMetrics": [{"metrics": [140 + i % 2, 3.0, float(i), 3.0 * i, None]} for i in range(1200)]}
    detail, stream = garmin.parse_streams(raw, "run", 3000)
    assert detail["decoupling"] == pytest.approx(0, abs=.1)
    assert len(stream["t"]) == 400 and stream["t"][1] == 4 and "cadence" not in stream and "power" not in stream
    assert garmin.parse_streams(raw, "run", 1200)[0]["decoupling"] is None
    assert garmin.parse_streams({}, "run", 3000) == ({"decoupling": None}, {})
    client.app.state.db.put_stream("garmin", "7", stream)
    assert client.get("/api/stream/garmin/7").status_code == 401
    client.post("/api/login", json={"password": PW})
    assert client.get("/api/stream/garmin/7").json()["hr"][0] == pytest.approx(140.33, abs=.01)
    assert client.get("/api/stream/garmin/8").json() == {}


def test_one_bad_day_does_not_stop_the_sync(db, cfg, fake):
    class Patchy(FakeGarmin):
        broken, seen = True, []

        def get_user_summary(self, d):
            if d[-1] == "5":
                raise GarminConnectConnectionError("No data received from server")
            return {"restingHeartRate": 48}

        def get_sleep_data(self, d):
            if self.broken and d[-1] == "7":
                raise GarminConnectConnectionError("500")
            return super().get_sleep_data(d)

        def get_activities_by_date(self, a, b):
            Patchy.seen.append(a)
            return super().get_activities_by_date(a, b) + [{"activityId": 1, "startTimeGMT": "kaputt", "duration": 5}]
    g = garmin.GarminSync(db, cfg, Patchy)
    g.connect("a", "b")
    assert g.sync() is True
    st = g.status()
    assert st["error"] is None and st["backfill_until"] == st["backfill_goal"]
    assert Patchy.seen[0] == st["backfill_goal"]  # Einheiten der ganzen Historie zuerst
    assert st["skipped"] == ["Einzelne Einheiten", "Schlaf einzelner Tage"]

    def nights():
        with db.conn() as c:
            return c.execute("SELECT COUNT(*) FROM daily WHERE metric='sleep_h'").fetchone()[0]
    before = nights()
    Patchy.broken = False
    assert g.sync() and nights() > before and not db.get("garmin_missed")


def test_outage_is_reported_and_retried_soon(db, cfg, fake):
    class Down(FakeGarmin):
        def get_user_summary(self, d):
            raise GarminConnectConnectionError("500")
        get_sleep_data = get_hrv_data = get_user_summary
    g = garmin.GarminSync(db, cfg, Down)
    assert g.due()
    g.connect("a", "b")
    assert g.sync() is False
    assert "nicht erreichbar" in g.status()["error"] and not g.due()
    g.last_run -= 21 * 60
    assert g.due()


def test_garmin_loads_streams_once(db, cfg, fake):
    calls = []

    class Runner(FakeGarmin):  # eigene Klasse, weil Abgleiche anderer Tests im Hintergrund weiterlaufen können
        def get_activities_by_date(self, a, b):
            return [{"activityId": int(b.replace("-", "")), "startTimeGMT": f"{b} 10:00:00", "duration": 1800.0,
                     "activityType": {"typeKey": "running"}}]

        def get_activity_details(self, i, *a):
            calls.append(i)
            return {}

    g = garmin.GarminSync(db, cfg, Runner)
    g.connect("a", "b")
    assert g.sync() and calls and len(calls) == len(set(calls))
    before = len(calls)
    assert g.sync() and len(calls) == before
    # Leere Verläufe gelten als geladen, die Oberfläche bietet sie aber nicht an.
    assert not any(a["stream"] for a in db.activities())
    db.put_stream("garmin", str(calls[0]), {"t": [0, 1]})
    assert [a["ext_id"] for a in db.activities() if a["stream"]] == [str(calls[0])]
