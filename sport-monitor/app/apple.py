"""Apple Health: Export-Archiv (export.zip) und laufende Pushes der App "Health Auto Export"."""
import re
import zipfile
from collections import defaultdict
from datetime import datetime, timedelta

from defusedxml.ElementTree import iterparse

SOURCE = "apple"
SUM_METRICS = {"steps", "active_kcal"}
LAST_METRICS = {"weight", "body_fat"}

XML_METRICS = {
    "HKQuantityTypeIdentifierRestingHeartRate": "rhr",
    "HKQuantityTypeIdentifierHeartRateVariabilitySDNN": "hrv_sdnn",
    "HKQuantityTypeIdentifierStepCount": "steps",
    "HKQuantityTypeIdentifierActiveEnergyBurned": "active_kcal",
    "HKQuantityTypeIdentifierBodyMass": "weight",
    "HKQuantityTypeIdentifierBodyFatPercentage": "body_fat",
    "HKQuantityTypeIdentifierVO2Max": "vo2max_run",
    "HKQuantityTypeIdentifierOxygenSaturation": "spo2",
    "HKQuantityTypeIdentifierRespiratoryRate": "respiration",
}
PUSH_METRICS = {
    "resting_heart_rate": "rhr",
    "heart_rate_variability": "hrv_sdnn",
    "step_count": "steps",
    "active_energy": "active_kcal",
    "weight_body_mass": "weight",
    "body_mass": "weight",
    "body_fat_percentage": "body_fat",
    "vo2_max": "vo2max_run",
    "vo2max": "vo2max_run",
    "blood_oxygen_saturation": "spo2",
    "oxygen_saturation": "spo2",
    "respiratory_rate": "respiration",
}
STAGES = {
    "HKCategoryValueSleepAnalysisAsleep": "asleep",
    "HKCategoryValueSleepAnalysisAsleepUnspecified": "asleep",
    "HKCategoryValueSleepAnalysisAsleepCore": "light",
    "HKCategoryValueSleepAnalysisAsleepDeep": "deep",
    "HKCategoryValueSleepAnalysisAsleepREM": "rem",
    "HKCategoryValueSleepAnalysisAwake": "awake",
    "Asleep": "asleep", "Unspecified": "asleep", "Core": "light",
    "Deep": "deep", "REM": "rem", "Awake": "awake",
}
# Health Auto Export liefert den Namen in der Sprache des iPhones.
SPORT_WORDS = (
    ("swim", ("swim", "schwimm")),
    ("ride", ("cycl", "bik", "radfahr", "fahrrad")),
    ("strength", ("strength", "kraft")),
)
LENGTH = {"km": 1000, "m": 1, "mi": 1609.344, "yd": 0.9144, "ft": 0.3048}
ENERGY = {"kcal": 1, "Cal": 1, "kJ": 1 / 4.184}


class BadFile(ValueError):
    pass


def parse_dt(text):
    return datetime.strptime(text, "%Y-%m-%d %H:%M:%S %z")


def sport_of(name):
    n = (name or "").replace("HKWorkoutActivityType", "").lower()
    if re.search(r"\b(run|running|lauf|laufen|laufband)\b", n):
        return "run"
    if "swimbikerun" in n:
        return "other"
    for sport, words in SPORT_WORDS:
        if any(w in n for w in words):
            return sport
    return "other"


def convert(metric, value, unit):
    unit = unit or ""
    if metric == "active_kcal":
        if unit not in ENERGY:
            raise BadFile(f"Unbekannte Energieeinheit: {unit}")
        return value * ENERGY[unit]
    if metric == "weight":
        factor = {"kg": 1, "lb": 0.45359237, "lbs": 0.45359237, "g": 0.001, "st": 6.35029}.get(unit)
        if factor is None:
            raise BadFile(f"Unbekannte Gewichtseinheit: {unit}")
        return value * factor
    if metric in ("spo2", "body_fat") and value <= 1:
        return value * 100
    return value


def summarize(metric, by_device):
    """by_device: {gerät: [(zeit, wert)]} eines Tages.

    Uhr und Telefon zählen dieselben Schritte, deshalb gewinnt bei Summen das Gerät
    mit dem höchsten Wert, statt beide zu addieren.
    """
    if metric in SUM_METRICS:
        return max(sum(v for _, v in s) for s in by_device.values())
    points = sorted(p for s in by_device.values() for p in s)
    if metric in LAST_METRICS:
        return points[-1][1]
    return sum(v for _, v in points) / len(points)


# ---------- Schlaf ----------

def nights(segments):
    """segments: [(gerät, start, ende, phase)] mit lokalen datetimes. Gibt {datum: werte} zurück."""
    by_device = defaultdict(list)
    for device, start, end, stage in segments:
        if end > start:
            by_device[device].append((start, end, stage))
    best = {}
    for segs in by_device.values():
        blocks = []
        for seg in sorted(segs):
            if blocks and seg[0] - max(s[1] for s in blocks[-1][-5:]) <= timedelta(hours=2):
                blocks[-1].append(seg)
            else:
                blocks.append([seg])
        for block in blocks:
            hours = defaultdict(float)
            for start, end, stage in block:
                hours[stage] += (end - start).total_seconds() / 3600
            asleep = [s for s in block if s[2] != "awake"]
            if not asleep:
                continue
            total = sum(v for k, v in hours.items() if k != "awake")
            staged = hours["deep"] + hours["rem"] > 0
            day = max(s[1] for s in asleep).date().isoformat()
            rank = (staged, total)
            if day not in best or rank > best[day][0]:
                row = {"sleep_h": total, "bedtime": bedtime(min(s[0] for s in asleep))}
                if staged:
                    row.update(sleep_light_h=hours["light"], sleep_deep_h=hours["deep"],
                               sleep_rem_h=hours["rem"], sleep_awake_h=hours["awake"])
                best[day] = (rank, row)
    return {day: row for day, (_, row) in best.items()}


def bedtime(dt):
    """Stunden relativ zu Mitternacht, 23:00 ist -1."""
    h = dt.hour + dt.minute / 60
    return h - 24 if h >= 12 else h


# ---------- Export-Archiv ----------

def import_export(db, path):
    """Liest export.zip oder export.xml als Strom, damit auch mehrere GB in wenig RAM passen."""
    if zipfile.is_zipfile(path):
        with zipfile.ZipFile(path) as z:
            names = [n for n in z.namelist()
                     if n.lower().endswith(".xml") and "cda" not in n.lower() and n.count("/") <= 1]
            if not names:
                raise BadFile("Im Archiv ist keine Exportdatei von Apple Health.")
            name = max(names, key=lambda n: z.getinfo(n).file_size)
            with z.open(name) as f:
                return _import_xml(db, f)
    with open(path, "rb") as f:
        return _import_xml(db, f)


def _import_xml(db, stream):
    values = defaultdict(lambda: defaultdict(list))
    segments, workouts, root, depth = [], 0, None, 0
    for event, el in iterparse(stream, events=("start", "end")):
        if event == "start":
            if root is None:
                root = el
                if el.tag != "HealthData":
                    raise BadFile("Das ist kein Export aus Apple Health.")
            depth += 1
            continue
        depth -= 1
        if depth != 1:
            continue
        if el.tag == "Record":
            kind = el.get("type")
            metric = XML_METRICS.get(kind)
            if metric:
                value = convert(metric, float(el.get("value")), el.get("unit"))
                ts = el.get("startDate")
                values[(ts[:10], metric)][el.get("sourceName")].append((ts, value))
            elif kind == "HKCategoryTypeIdentifierSleepAnalysis":
                stage = STAGES.get(el.get("value"))
                if stage:
                    segments.append((el.get("sourceName"), el.get("startDate")[:19],
                                     el.get("endDate")[:19], stage))
        elif el.tag == "Workout":
            db.put_activity(SOURCE, _xml_workout(el))
            workouts += 1
        root.clear()
    rows = [(day, metric, summarize(metric, dev)) for (day, metric), dev in values.items()]
    db.put_daily(SOURCE, rows)
    _store_segments(db, segments)
    days = [d for d, _ in values]
    return {"days": len(set(days)), "workouts": workouts,
            "from": min(days, default=None), "to": max(days, default=None)}


def _xml_workout(el):
    start, end = parse_dt(el.get("startDate")), parse_dt(el.get("endDate"))
    factor = {"min": 60, "s": 1, "hr": 3600}.get(el.get("durationUnit", "min"), 60)
    seconds = float(el.get("duration")) * factor if el.get("duration") else (end - start).total_seconds()
    d = {}
    for st in el.findall("WorkoutStatistics"):
        kind, unit = st.get("type", ""), st.get("unit")
        if "Distance" in kind and st.get("sum") and unit in LENGTH:
            d["distance"] = float(st.get("sum")) * LENGTH[unit]
        elif kind.endswith("HeartRate"):
            d["avg_hr"] = _num(st.get("average"))
            d["max_hr"] = _num(st.get("maximum"))
        elif kind.endswith("ActiveEnergyBurned") and st.get("sum") and unit in ENERGY:
            d["calories"] = float(st.get("sum")) * ENERGY[unit]
        elif kind.endswith("CyclingPower"):
            d["avg_power"] = _num(st.get("average"))
            d["max_power"] = _num(st.get("maximum"))
    if "distance" not in d and el.get("totalDistance") and el.get("totalDistanceUnit") in LENGTH:
        d["distance"] = float(el.get("totalDistance")) * LENGTH[el.get("totalDistanceUnit")]
    return _activity(el.get("workoutActivityType"), start, seconds, d)


def _num(x):
    return float(x) if x not in (None, "") else None


def _activity(name, start, seconds, data):
    # Die Startzeit als Schlüssel hält Archiv und Push derselben Einheit zusammen.
    return {"ext_id": str(int(start.timestamp())), "start_utc": start.timestamp(),
            "start_local": start.strftime("%Y-%m-%dT%H:%M:%S"), "sport": sport_of(name),
            "name": (name or "Training").replace("HKWorkoutActivityType", ""),
            "duration": seconds, "data": {k: v for k, v in data.items() if v is not None}}


def _store_segments(db, segments):
    if not segments:
        return
    first = min(s[1] for s in segments).replace("T", " ")
    since = (datetime.fromisoformat(first) - timedelta(days=2)).isoformat(sep=" ")
    with db.conn() as c:
        c.executemany("INSERT OR IGNORE INTO sleep_segments VALUES(?,?,?,?)", segments)
        rows = c.execute("SELECT * FROM sleep_segments WHERE start>=?", (since,)).fetchall()
    found = nights([(r["device"], datetime.fromisoformat(r["start"]),
                     datetime.fromisoformat(r["end"]), r["stage"]) for r in rows])
    # Ältere Nächte könnten am Rand abgeschnitten sein und bleiben unangetastet.
    db.put_daily(SOURCE, [(day, m, v) for day, row in found.items() if day >= first[:10]
                          for m, v in row.items()])


# ---------- Push von Health Auto Export ----------

def import_push(db, payload):
    data = payload.get("data") if isinstance(payload, dict) else None
    if not isinstance(data, dict):
        raise BadFile("Erwartet wird JSON im Format von Health Auto Export.")
    samples, segments, direct = [], [], []
    for block in data.get("metrics") or []:
        name, unit = block.get("name"), block.get("units")
        for p in block.get("data") or []:
            if name == "sleep_analysis":
                _push_sleep(p, segments, direct)
            elif name in PUSH_METRICS and p.get("qty") is not None:
                metric = PUSH_METRICS[name]
                samples.append((metric, p["date"], p.get("source") or "",
                                convert(metric, float(p["qty"]), unit)))
    _store_samples(db, samples)
    db.put_daily(SOURCE, direct)
    _store_segments(db, segments)
    workouts = data.get("workouts") or []
    for w in workouts:
        db.put_activity(SOURCE, _push_workout(w))
    return {"samples": len(samples), "nights": len({d for d, _, _ in direct}),
            "sleep_segments": len(segments), "workouts": len(workouts)}


def _push_sleep(p, segments, direct):
    if p.get("value"):
        stage = STAGES.get(p["value"])
        start, end = p.get("startDate") or p.get("start"), p.get("endDate") or p.get("end")
        if stage and start and end:
            segments.append((p.get("source") or "", start[:19], end[:19], stage))
        return
    stages = {k: float(p.get(k) or 0) for k in ("asleep", "core", "deep", "rem", "awake")}
    total = p.get("totalSleep") or sum(v for k, v in stages.items() if k != "awake")
    if not total:
        return
    day = (p.get("sleepEnd") or p["date"])[:10]
    direct.append((day, "sleep_h", total))
    if stages["deep"] + stages["rem"]:
        direct += [(day, "sleep_light_h", stages["core"]), (day, "sleep_deep_h", stages["deep"]),
                   (day, "sleep_rem_h", stages["rem"]), (day, "sleep_awake_h", stages["awake"])]
    if p.get("sleepStart"):
        direct.append((day, "bedtime", bedtime(datetime.fromisoformat(p["sleepStart"][:19]))))


def _store_samples(db, samples):
    """Einzelwerte werden aufgehoben, weil ein Push nur den Zuwachs seit dem letzten enthalten kann."""
    if not samples:
        return
    touched = {(m, ts[:10]) for m, ts, _, _ in samples}
    rows = []
    with db.conn() as c:
        c.executemany("INSERT OR REPLACE INTO samples VALUES(?,?,?,?)", samples)
        for metric, day in touched:
            dev = defaultdict(list)
            for r in c.execute("SELECT * FROM samples WHERE metric=? AND ts>=? AND ts<?",
                               (metric, day, day + "~")):
                dev[r["device"]].append((r["ts"], r["value"]))
            value = summarize(metric, dev)
            if metric in SUM_METRICS:
                old = c.execute("SELECT value FROM daily WHERE date=? AND source=? AND metric=?",
                                (day, SOURCE, metric)).fetchone()
                value = max(value, old[0]) if old else value
            rows.append((day, metric, value))
    db.put_daily(SOURCE, rows)


def _qty(obj, table=None):
    if not isinstance(obj, dict) or obj.get("qty") is None:
        return None
    if table is None:
        return float(obj["qty"])
    factor = table.get(obj.get("units"))
    return float(obj["qty"]) * factor if factor else None


def _push_workout(w):
    start, end = parse_dt(w["start"]), parse_dt(w["end"])
    hr = w.get("heartRate") or {}
    series = [p.get("Avg", p.get("qty")) for p in w.get("heartRateData") or []]
    series = [float(v) for v in series if v]
    power = [float(p["qty"]) for p in w.get("cyclingPower") or [] if p.get("qty") is not None]
    energy = w.get("activeEnergyBurned")
    if energy is None and isinstance(w.get("activeEnergy"), dict):
        energy = w["activeEnergy"]
    d = {
        "distance": _qty(w.get("distance"), LENGTH),
        "calories": _qty(energy, ENERGY),
        "avg_hr": _qty(w.get("avgHeartRate")) or _qty(hr.get("avg"))
        or (sum(series) / len(series) if series else None),
        "max_hr": _qty(w.get("maxHeartRate")) or _qty(hr.get("max")) or max(series, default=None),
        "elevation": _qty(w.get("elevationUp"), LENGTH),
        "avg_power": sum(power) / len(power) if power else None,
        "swolf": w.get("swolfScore"),
        "hr_series": [round(v) for v in series] or None,
    }
    return _activity(w.get("name"), start, float(w.get("duration") or (end - start).total_seconds()), d)
