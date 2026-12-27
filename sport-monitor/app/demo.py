"""Erfundene Beispieldaten für DEMO=1. Liegen in einer eigenen Datenbank."""
import json
import math
import random
from datetime import datetime, timedelta, timezone

WEEK = {0: None, 1: "ride", 2: "strength", 3: "run", 4: "swim", 5: "ride", 6: "run"}


HABITS = ["Kein Alkohol", "Mobility 10 Minuten", "Vor 23 Uhr im Bett"]


def seed(db, today, days=760):
    version = f"{today.isoformat()}/3"
    if db.get("demo_day") == version:
        return
    with db.conn() as c:
        for table in ("daily", "activities", "thresholds", "streams", "habit_log"):
            c.execute(f"DELETE FROM {table}")
        c.executemany("INSERT INTO thresholds VALUES(?,?,?,?,?,?,'manuell')", [
            ((today - timedelta(days=days)).isoformat(), 238, 166, 188, 282, 112),
            ((today - timedelta(days=120)).isoformat(), 252, 167, 188, 274, 108)])
    db.set("habits", HABITS)
    db.set("goal", {"name": "Frühjahrsmarathon", "date": (today + timedelta(days=119)).isoformat(), "sport": "run",
                    "km": 42.195, "target_s": 12000, "best_s": 12690, "target_ctl": None})
    rng, extra, sober = random.Random(7), random.Random(11), True
    ticks = []
    fatigue = 0.0
    for i in range(days):
        day = today - timedelta(days=days - 1 - i)
        iso, trend = day.isoformat(), i / days
        block = 0.55 if (i // 7) % 4 == 3 else 1.0
        sick = days - 185 <= i <= days - 179
        strain = fatigue + (2.2 if sick else 0)
        light, deep = 3.9 + rng.gauss(0, .35), 1.25 + rng.gauss(0, .2)
        rem = 1.75 + rng.gauss(0, .25)
        if i >= days - 3:  # drei kurze Nächte, damit die Frühwarnung etwas zu zeigen hat
            light -= 1.1
        sleep = light + deep + rem
        late = rng.gauss(0, .45) + (.8 if day.weekday() >= 5 else 0)
        effect = 4.4 * (sleep - 6.9) - 2.2 * late - (0 if sober else 4)
        sober = extra.random() < .72
        if i >= days - 200:
            ticks += [(iso, h) for h, on in zip(HABITS, (sober, extra.random() < .55, late < .1)) if on and i < days - 1]
        rows = {
            "sleep_h": sleep, "sleep_light_h": light, "sleep_deep_h": deep, "sleep_rem_h": rem,
            "sleep_awake_h": abs(rng.gauss(.4, .15)), "sleep_score": min(98, 78 + (sleep - 7) * 11 + rng.gauss(0, 4)),
            "bedtime": -1.0 + late,
            "hrv_rmssd": 54 + 7 * trend - 6 * strain + effect + rng.gauss(0, 3),
            "rhr": 50 - 4 * trend + 2.6 * strain + rng.gauss(0, 1.1),
            "stress": 28 + 6 * strain + rng.gauss(0, 4), "body_battery": max(20, 88 - 12 * strain + rng.gauss(0, 5)),
            "readiness": max(5, min(99, 74 - 20 * strain + rng.gauss(0, 7))),
            "respiration": 13.6 + rng.gauss(0, .3), "spo2": 96 + rng.gauss(0, .6),
            "steps": max(1500, rng.gauss(9200, 2300)), "active_kcal": max(200, rng.gauss(720, 210)),
        }
        if i % 3 == 0:
            rows["weight"] = 76.5 - 2.4 * trend + rng.gauss(0, .35)
        if i % 4 == 0:
            rows["vo2max_run"] = 49 + 3.4 * trend + rng.gauss(0, .25)
            rows["vo2max_ride"] = 52 + 4 * trend + rng.gauss(0, .25)
        db.put_daily("garmin", [(iso, k, v) for k, v in rows.items()])
        sport = None if sick else WEEK[day.weekday()]
        load = 0
        if sport and rng.random() > .1 and i < days - 1:
            load = _session(db, rng, day, sport, trend, block, day.weekday() >= 5)
            if i >= days - 90 and sport in ("ride", "run"):
                _stream(db, extra, f"demo-{iso}", sport)
        fatigue = fatigue * .62 + load * .55
    with db.conn() as c:
        c.executemany("INSERT INTO habit_log VALUES(?,?)", ticks)
    db.set("demo_day", version)


def _stream(db, rng, ext_id, sport):
    """Verlauf passend zu den Mittelwerten der Einheit: Hügel, Intervalle, träger Puls."""
    with db.conn() as c:
        row = c.execute("SELECT name, duration, data FROM activities WHERE ext_id=?", (ext_id,)).fetchone()
    d, n, sec = json.loads(row["data"]), 400, row["duration"]
    blocks = row["name"] == "Schwellenintervalle" or row["name"] == "Tempolauf"
    effort, elevation, hill, phase = [], [], 0.0, rng.uniform(0, 6)
    for i in range(n):
        x = i / n
        hill = math.sin(x * 14 + phase) * .6 + math.sin(x * 37) * .4
        elevation.append(210 + hill * (45 if sport == "ride" else 14))
        on = blocks and .2 < x < .85 and (x - .2) / .13 % 1 < .68
        level = (1.32 if on else .78) if blocks else 1 + .05 * hill
        effort.append(level * min(1, .72 + x * 6) * rng.gauss(1, .06 if sport == "ride" else .02))
    middle = sum(effort) / n
    out = {"t": [round(sec * i / n) for i in range(n)], "elevation": elevation, "hr": [], "cadence": []}
    pulse, speed = d["avg_hr"] - 25, d["distance"] / sec
    for i, e in enumerate(effort):
        e /= middle
        pulse += (d["avg_hr"] * (1 + .32 * (e - 1)) * (.985 + .03 * i / n) - pulse) * .16
        out["hr"].append(round(pulse + rng.gauss(0, .8)))
        out["cadence"].append(round(d["cadence"] + rng.gauss(0, 2) + 4 * (e - 1)))
        out.setdefault("speed", []).append(round(speed * (e if sport == "run" else 1 + .35 * (e - 1)), 2))
        if sport == "ride":
            out.setdefault("power", []).append(round(d["avg_power"] * e))
    scale, total, out["dist"] = speed * n / sum(out["speed"]), 0, []
    for v in out["speed"]:
        out["dist"].append(round(total, 1))
        total += v * scale * sec / n
    out["elevation"] = [round(v, 1) for v in out["elevation"]]
    db.put_stream("garmin", ext_id, out)


def _session(db, rng, day, sport, trend, block, long):
    hard = rng.random() < .4 and not long
    hours = {"ride": 2.9 if long else 1.2, "run": 1.45 if long else .85, "swim": .85, "strength": .95}[sport] \
        * block * rng.uniform(.88, 1.12)
    sec = hours * 3600
    hr = (154 if hard else 138) + rng.gauss(0, 3)
    split = (.22, .30, .18, .22, .08) if hard else (.34, .44, .15, .06, .01)
    d = {"avg_hr": hr, "max_hr": min(188, hr + rng.uniform(18, 34)), "moving": sec * .97,
         "calories": hours * 640, "zones": [sec * z for z in split]}
    detail, name = None, ""
    if sport == "ride":
        ftp = 238 + 20 * trend
        np = ftp * ((.88 if hard else .70) + rng.gauss(0, .025))
        d.update(np=np, avg_power=np * .93, distance=hours * 30500 * rng.uniform(.92, 1.06),
                 elevation=hours * 260, cadence=87 + rng.gauss(0, 2), curve={
                     5: ftp * 3.5 * rng.uniform(.75, 1), 30: ftp * 2.25 * rng.uniform(.75, 1),
                     60: ftp * 1.75 * rng.uniform(.75, 1), 300: ftp * 1.2 * rng.uniform(.8, 1),
                     1200: ftp * 1.05 * rng.uniform(.82, 1), 3600: ftp * .97 * rng.uniform(.8, 1)})
        if hours < 1:
            d["curve"].pop(3600)
        name = "Lange Ausfahrt" if long else "Schwellenintervalle" if hard else "Grundlage Rad"
    elif sport == "run":
        pace = (286 if hard else 335) - 16 * trend + rng.gauss(0, 5)
        d.update(distance=sec * .97 / pace * 1000, elevation=hours * 70, cadence=172 + rng.gauss(0, 3))
        name = "Langer Lauf" if long else "Tempolauf" if hard else "Lockerer Lauf"
    elif sport == "swim":
        pace = 122 - 9 * trend + rng.gauss(0, 2)
        d.update(distance=round(sec * .8 / pace * 4) * 25, moving=sec * .8, swolf=43 - 3 * trend + rng.gauss(0, .8))
        name = "Schwimmtraining"
    else:
        d.update(avg_hr=112 + rng.gauss(0, 4), max_hr=148, zones=[sec * .7, sec * .25, sec * .05, 0, 0])
        lifts = [("Kniebeuge", "Beine", 92), ("Kreuzheben", "Rücken", 112), ("Bankdrücken", "Brust", 70),
                 ("Rudern", "Rücken", 64), ("Schulterdrücken", "Schultern", 42)]
        detail = {"lifts": [{"name": n, "muscle": mu, "sets": 4, "reps": 24,
                             "volume": 24 * kg * .78 * (1 + .18 * trend),
                             "e1rm": kg * (1 + .18 * trend) * rng.uniform(.97, 1.02)} for n, mu, kg in lifts]}
        name = "Kraft Ganzkörper"
    if sport in ("ride", "run") and hours > .66:
        detail = {"decoupling": max(-1.5, rng.gauss(6.2 - 2.6 * trend, 1.6))}
    start = datetime(day.year, day.month, day.day, 9 if long else 17, 30, tzinfo=timezone.utc)
    db.put_activity("garmin", {"ext_id": f"demo-{day.isoformat()}", "start_utc": start.timestamp(),
                               "start_local": start.strftime("%Y-%m-%dT%H:%M:%S"), "sport": sport, "name": name,
                               "duration": sec, "data": d})
    if detail:
        with db.conn() as c:
            c.execute("UPDATE activities SET detail=? WHERE ext_id=?", (json.dumps(detail), f"demo-{day.isoformat()}"))
    return math.sqrt(hours) * (1.1 if hard else .7)
