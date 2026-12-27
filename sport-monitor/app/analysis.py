"""Baut aus gespeicherten Rohdaten die Antwort für die Oberfläche."""
from collections import defaultdict
from datetime import timedelta
from statistics import median

from . import alerts, metrics as m

HISTORY_DAYS = 430
DAILY_FIELDS = ["sleep_deep_h", "sleep_rem_h", "sleep_light_h", "sleep_awake_h", "sleep_score", "bedtime",
                "stress", "body_battery", "readiness", "respiration", "spo2", "steps", "active_kcal",
                "vo2max_run", "vo2max_ride", "weight", "body_fat"]


def hr_zones(data, max_hr):
    if data.get("zones"):
        return data["zones"]
    if not data.get("hr_series") or not max_hr:
        return None
    zones = [0.0] * 5
    for hr in data["hr_series"]:
        zones[sum(hr >= max_hr * limit for limit in (0.6, 0.7, 0.8, 0.9))] += 1
    return zones


def enrich(activities, daily, history):
    """Ergänzt Last, Intensität und abgeleitete Werte je Einheit."""
    peak = max((a["data"].get("max_hr") or 0 for a in activities), default=0) or None
    out = []
    for a in activities:
        day, d = a["start_local"][:10], a["data"]
        th = m.thresholds_for(day, history, peak)
        rest = daily.get(day, {}).get("rhr")
        load, method, factor = m.session_load(a["sport"], a["duration"], d, th, rest)
        zones = hr_zones(d, th["max_hr"])
        moving = d.get("moving") or a["duration"]
        dist = d.get("distance")
        output = (d.get("np") or d.get("avg_power")) if a["sport"] == "ride" else (
            (d.get("gap_speed") or dist / moving) * 60 if a["sport"] == "run" and dist and moving else None)
        out.append({
            "id": f"{a['source']}:{a['ext_id']}", "source": a["source"], "date": day,
            "start": a["start_local"], "sport": a["sport"], "name": a["name"], "duration": a["duration"],
            "load": load, "method": method, "factor": factor, "distance": dist,
            # Sekunden je km beziehungsweise je 100 m
            "pace": moving / dist * (100 if a["sport"] == "swim" else 1000) if dist else None,
            "avg_hr": d.get("avg_hr"), "max_hr": d.get("max_hr"), "np": d.get("np"),
            "avg_power": d.get("avg_power"), "elevation": d.get("elevation"), "calories": d.get("calories"),
            "cadence": d.get("cadence"), "swolf": d.get("swolf"), "curve": d.get("curve"),
            # Anteile statt Sekunden, weil Apple Messpunkte zählt und Garmin Zeit.
            "zones": [z / sum(zones) for z in zones] if zones and sum(zones) else None,
            "ef": output / d["avg_hr"] if output and d.get("avg_hr") else None,
            "decoupling": (a["detail"] or {}).get("decoupling"),
            "lifts": (a["detail"] or {}).get("lifts"),
            "stream": bool(a.get("stream")),
        })
    return out


# Einfache, nachvollziehbare Regeln. Bewusst eine Orientierung, keine Vorschrift.
ADVICE = {
    "none": ["Noch keine Einschätzung", "Dafür braucht es mindestens 14 Nächte mit HRV oder Ruhepuls."],
    "rest": ["Erholung zuerst", "Deine Werte liegen klar unter deinem Normalbereich."],
    "brake": ["Belastung bremsen", "Die letzten 7 Tage waren deutlich härter als dein Monatsschnitt."],
    "easy": ["Locker bis moderat", "Du bist noch nicht ganz erholt. Harte Intervalle besser verschieben."],
    "go": ["Bereit für Belastung", "Du liegst etwa auf deinem üblichen Niveau oder darüber."],
}


# Mit HRV und Ruhepuls auf der eigenen Basis und 7 von 8 Stunden Schlaf ergibt sich etwa 63.
def advice(recovery, fitness):
    score, acwr = recovery["score"], fitness["acwr"]
    if score is None:
        return "none"
    if score < 35:
        return "rest"
    if acwr and acwr > 1.5:
        return "brake"
    return "easy" if score < 60 else "go"


FACTORS = [
    # Schlüssel, Quelle des Werts, Zielwerte
    ("sleep", lambda rows, i: rows[i]["sleep_h"]),
    ("bedtime", lambda rows, i: rows[i]["bedtime"]),
    ("load", lambda rows, i: rows[i - 1]["load"]),
]


def insights(rows):
    """Sucht in den letzten 180 Tagen, womit HRV und Ruhepuls am Morgen zusammenhängen."""
    rows, out = rows[-181:], []
    for name, value in FACTORS:
        for target in ("hrv", "rhr"):
            pairs = [(value(rows, i), rows[i][target]) for i in range(1, len(rows))]
            pairs = [(x, y) for x, y in pairs if x is not None and y is not None]
            if not pairs:
                continue
            xs = sorted(x for x, _ in pairs)
            split = xs[int(len(xs) * 0.75)] if name == "load" else median(xs)
            found = m.group_difference(pairs, split)
            if found:
                out.append({"factor": name, "target": target, "split": split, **found})
    return out


def habit_effects(names, log, rows):
    """HRV am Morgen nach Tagen mit Haken gegen Tage ohne. Zählt erst ab dem ersten Haken."""
    out = {}
    for name in names:
        first = min((d for d, done in log.items() if name in done), default=None)
        if not first:
            continue
        pairs = [(1 if name in log.get(a["date"], ()) else 0, b["hrv"])
                 for a, b in zip(rows, rows[1:]) if a["date"] >= first and b["hrv"] is not None]
        found = m.group_difference(pairs, 0.5)
        if found:
            out[name] = found
    return out


def tidy(value):
    """Rundet für die Übertragung, mehr als drei Stellen zeigt die Oberfläche nirgends."""
    if isinstance(value, float):
        return round(value, 3)
    if isinstance(value, dict):
        return {k: tidy(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [tidy(v) for v in value]
    return value


def dashboard(db, today):
    """Tageswerte und Einheiten. Zeiträume und Wochen schneidet die Oberfläche selbst zu."""
    daily, history, raw = db.daily(), db.thresholds(), db.activities()
    acts = enrich(raw, daily, history)
    end = today.isoformat()
    acts = [a for a in acts if a["date"] <= end]
    known = [a["date"] for a in acts] + [d for d in daily if d <= end]
    if not known:
        return {"empty": True, "today": end}
    first = min(known)
    days = list(m.day_range(first, end))
    loads = defaultdict(float)
    for a in acts:
        loads[a["date"]] += a["load"]
    fit = m.fitness_series(loads, first, end)
    need = db.get("sleep_need", 8.0)
    rec, hrv_kind = m.recovery_series(days, daily, need)
    rows = []
    for f, r in zip(fit, rec):
        extra = {k: daily.get(r["date"], {}).get(k) for k in DAILY_FIELDS}
        rows.append({**f, **r, **extra, "advice": advice(r, f)})
    start = (today - timedelta(days=HISTORY_DAYS - 1)).isoformat()
    peak = max((a["max_hr"] or 0 for a in acts), default=0) or None
    now = rows[-1]
    names, log = db.get("habits", []), db.habit_log()
    # Für den Jahresvergleich reichen wenige Spalten, dafür zwei volle Kalenderjahre.
    last_year = f"{today.year - 1}-01-01"
    return tidy({
        "empty": False, "today": end, "first": first, "sleep_need": need, "hrv_kind": hrv_kind,
        "thresholds": m.thresholds_for(end, history, peak),
        "target": m.load_target([f["load"] for f in fit[:-1]], now["score"]),
        "advice": ADVICE,
        "insights": insights(rows),
        "alerts": alerts.find(rows, acts, need),
        "goal": db.get("goal"),
        "habits": {"names": names, "log": {d: v for d, v in log.items() if d >= start},
                   "effects": habit_effects(names, log, rows)},
        "years": [[a["date"], a["sport"], a["duration"], a["distance"] or 0, a["elevation"] or 0]
                  for a in acts if a["date"] >= last_year],
        "days": [r for r in rows if r["date"] >= start],
        "activities": [a for a in acts if a["date"] >= start],
    })
