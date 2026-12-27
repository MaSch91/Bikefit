"""Baut aus gespeicherten Rohdaten die Antwort für die Oberfläche."""
from collections import defaultdict
from datetime import date, timedelta

from . import metrics as m

CURVE = [("5", "5 s"), ("30", "30 s"), ("60", "1 min"), ("300", "5 min"), ("1200", "20 min"), ("3600", "60 min")]
MUSCLE_ORDER = ["Beine", "Rücken", "Brust", "Schultern", "Arme", "Rumpf", "Sonstige"]
DAILY_FIELDS = ["sleep_deep_h", "sleep_rem_h", "sleep_light_h", "sleep_awake_h", "sleep_score", "bedtime",
                "stress", "body_battery", "readiness", "respiration", "spo2", "steps", "active_kcal",
                "vo2max_run", "vo2max_ride", "weight", "body_fat"]


def monday(day):
    d = date.fromisoformat(day)
    return (d - timedelta(days=d.weekday())).isoformat()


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
            "zones3": m.three_zones(zones), "zone_total": sum(zones) if zones else 0,
            "ef": output / d["avg_hr"] if output and d.get("avg_hr") else None,
            "decoupling": (a["detail"] or {}).get("decoupling"),
            "lifts": (a["detail"] or {}).get("lifts"),
        })
    return out


def weekly(acts, start, end):
    weeks, out = defaultdict(lambda: defaultdict(lambda: defaultdict(float))), []
    for a in acts:
        cell = weeks[monday(a["date"])][a["sport"]]
        cell["load"] += a["load"]
        cell["hours"] += a["duration"] / 3600
        cell["km"] += (a["distance"] or 0) / 1000
        cell["count"] += 1
    day = date.fromisoformat(monday(start))
    while day.isoformat() <= end:
        key = day.isoformat()
        out.append({"week": key, "sports": {s: dict(v) for s, v in weeks.get(key, {}).items()}})
        day += timedelta(days=7)
    return out


def best_curve(rides):
    best = {}
    for a in rides:
        for sec, watts in (a["curve"] or {}).items():
            if watts > best.get(sec, 0):
                best[sec] = watts
    return best


def strength(acts, weeks):
    by_week = {w["week"]: defaultdict(lambda: [0, 0.0]) for w in weeks}
    lifts = defaultdict(list)
    for a in acts:
        for lift in a["lifts"] or []:
            cell = by_week.get(monday(a["date"]), defaultdict(lambda: [0, 0.0]))[lift["muscle"]]
            cell[0] += lift["sets"]
            cell[1] += lift["volume"]
            if lift["e1rm"]:
                lifts[lift["name"]].append({"date": a["date"], "e1rm": lift["e1rm"]})
    top = sorted(lifts.items(), key=lambda kv: -len(kv[1]))[:6]
    return {"weeks": [{"week": w, "sets": {k: v[0] for k, v in c.items()},
                       "volume": sum(v[1] for v in c.values())} for w, c in by_week.items()],
            "muscles": MUSCLE_ORDER, "lifts": [{"name": n, "points": p} for n, p in top]}


def advice(rec, fit):
    """Einfache, nachvollziehbare Regeln. Bewusst eine Orientierung, keine Vorschrift."""
    if not rec or rec["score"] is None:
        return {"level": "none", "title": "Noch keine Einschätzung",
                "text": "Dafür braucht es mindestens 14 Nächte mit HRV oder Ruhepuls."}
    s, acwr = rec["score"], (fit or {}).get("acwr")
    if s < 35:
        return {"level": "critical", "title": "Erholung zuerst",
                "text": "Deine Werte liegen klar unter deinem Normalbereich. Ruhetag oder ganz locker."}
    if acwr and acwr > 1.5:
        return {"level": "warning", "title": "Belastung bremsen",
                "text": "Die letzten 7 Tage waren deutlich härter als dein Monatsschnitt."}
    if s < 50:
        return {"level": "warning", "title": "Locker bis moderat",
                "text": "Du bist noch nicht ganz erholt. Grundlage passt, harte Intervalle besser verschieben."}
    return {"level": "good", "title": "Bereit für Belastung",
            "text": "Erholung etwa auf deinem üblichen Niveau oder besser. Eine harte Einheit ist vertretbar."}


def last_value(rows, key):
    for r in reversed(rows):
        if r.get(key) is not None:
            return {"value": r[key], "date": r["date"]}
    return None


def dashboard(db, today, span):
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
    for row in rec:
        row.update({k: daily.get(row["date"], {}).get(k) for k in DAILY_FIELDS})

    start = max(first, (today - timedelta(days=span - 1)).isoformat())
    before = (date.fromisoformat(start) - timedelta(days=span)).isoformat()
    window = [a for a in acts if a["date"] >= start]
    previous = [a for a in acts if before <= a["date"] < start]
    weeks = weekly([a for a in acts if a["date"] >= monday(start)], start, end)
    zones = [0.0, 0.0, 0.0]
    for a in window:
        if a["zones3"]:
            # Pushes zählen Messpunkte, Garmin Sekunden: über die Dauer vergleichbar machen.
            for i, v in enumerate(a["zones3"]):
                zones[i] += v / a["zone_total"] * a["duration"]
    th = m.thresholds_for(end, history, max((a["max_hr"] or 0 for a in acts), default=0) or None)
    current = next((r for r in reversed(rec[-3:]) if r["score"] is not None), None)
    weight = last_value(rec, "weight")
    rides = [a for a in window if a["sport"] == "ride"]
    curve, old = best_curve(rides), best_curve([a for a in previous if a["sport"] == "ride"])
    recent = best_curve([a for a in acts if a["sport"] == "ride" and
                         a["date"] >= (today - timedelta(days=90)).isoformat()])
    return {
        "empty": False, "today": end, "start": start, "first": first, "sleep_need": need,
        "hrv_kind": hrv_kind, "thresholds": th,
        "now": {"recovery": current, "fitness": fit[-1], "advice": advice(current, fit[-1]),
                "weight": weight, "vo2max_run": last_value(rec, "vo2max_run"),
                "vo2max_ride": last_value(rec, "vo2max_ride"), "readiness": last_value(rec[-3:], "readiness"),
                "bedtime_spread": m.bedtime_spread([r["bedtime"] for r in rec[-14:]])},
        "fitness": [r for r in fit if r["date"] >= start],
        "recovery": [r for r in rec if r["date"] >= start],
        "weeks": weeks, "zones": zones if sum(zones) else None,
        "ride": {"curve": [{"label": l, "now": curve.get(s), "before": old.get(s)} for s, l in CURVE],
                 # 95 % der besten 20 Minuten der letzten 90 Tage
                 "eftp": recent["1200"] * 0.95 if recent.get("1200") else None},
        "strength": strength([a for a in acts if a["date"] >= monday(start)], weeks),
        "activities": [{k: v for k, v in a.items() if k not in ("curve", "zone_total")}
                       for a in reversed(window)],
    }
