"""KPI-Berechnung. Reine Funktionen ohne Datenbankzugriff, damit jede Formel testbar bleibt."""
import math
from datetime import date, timedelta
from statistics import mean, pstdev, stdev

SPORTS = ("ride", "run", "swim", "strength", "other")
CTL_DAYS, ATL_DAYS = 42, 7


# ---------- Schwellenwerte ----------

def thresholds_for(day, history, observed_max_hr=None):
    """Gültige Schwellen am Tag. Vor dem ersten Eintrag gilt der früheste."""
    out = {"ftp": None, "lthr": None, "max_hr": None, "run_pace": None, "swim_css": None}
    for key in out:
        entries = [(h["valid_from"], h[key]) for h in history if h.get(key)]
        past = [v for d, v in entries if d <= day]
        if past:
            out[key] = past[-1]
        elif entries:
            out[key] = entries[0][1]
    out["estimated"] = []
    if not out["max_hr"] and observed_max_hr:
        out["max_hr"] = observed_max_hr
        out["estimated"].append("max_hr")
    if not out["lthr"] and out["max_hr"]:
        out["lthr"] = round(out["max_hr"] * 0.89)
        out["estimated"].append("lthr")
    return out


# ---------- Belastung einer Einheit ----------

def trimp(minutes, hr, rest, max_hr):
    """Banister-TRIMP mit dem Exponenten 1,92."""
    x = (hr - rest) / (max_hr - rest)
    x = max(0.0, min(1.0, x))
    return minutes * x * 0.64 * math.exp(1.92 * x)


def session_load(sport, duration_s, d, th, rest_hr=None):
    """Trainingslast, bei der 100 einer Stunde an der Schwelle entspricht.

    Reihenfolge: Leistung, Pace, Puls, Dauer. Gibt (last, methode, intensitätsfaktor) zurück.
    """
    hours = duration_s / 3600
    if sport == "ride" and th["ftp"] and (d.get("np") or d.get("avg_power")):
        f = (d.get("np") or d["avg_power"]) / th["ftp"]
        return hours * f * f * 100, "Leistung", f
    moving = (d.get("moving") or duration_s) / 3600
    if sport == "run" and th["run_pace"] and d.get("distance") and moving:
        speed = d.get("gap_speed") or d["distance"] / (moving * 3600)
        f = speed * th["run_pace"] / 1000
        return moving * f * f * 100, "Pace", f
    if sport == "swim" and th["swim_css"] and d.get("distance") and moving:
        f = d["distance"] / (moving * 3600) * th["swim_css"] / 100
        return moving * f ** 3 * 100, "Pace", f
    hr = d.get("avg_hr")
    if hr and th["max_hr"] and th["lthr"]:
        rest = rest_hr or 55
        if rest < th["lthr"] < th["max_hr"]:
            hour = trimp(60, th["lthr"], rest, th["max_hr"])
            return trimp(duration_s / 60, hr, rest, th["max_hr"]) / hour * 100, "Puls", hr / th["lthr"]
    per_hour = {"ride": 50, "run": 60, "swim": 55, "strength": 40}.get(sport, 25)
    return hours * per_hour, "Dauer (grob)", None


# ---------- Verlauf ----------

def day_range(start, end):
    d, last = date.fromisoformat(start), date.fromisoformat(end)
    while d <= last:
        yield d.isoformat()
        d += timedelta(days=1)


def fitness_series(loads, start, end):
    """Fitness (CTL), Ermüdung (ATL), Form (TSB), ACWR, Monotonie und Strain je Tag.

    Form ist der Stand vor dem Training des Tages, also CTL minus ATL vom Vortag.
    """
    out, ctl, atl, hist = [], 0.0, 0.0, []
    for i, day in enumerate(day_range(start, end)):
        load = loads.get(day, 0.0)
        form = ctl - atl
        ctl += (load - ctl) / CTL_DAYS
        atl += (load - atl) / ATL_DAYS
        hist.append(load)
        week = hist[-7:]
        row = {"date": day, "load": load, "ctl": ctl, "atl": atl, "form": form,
               "acwr": None, "monotony": None, "strain": None, "ramp": None}
        if i >= 27:
            chronic = sum(hist[-28:]) / 4
            row["acwr"] = sum(week) / chronic if chronic else None
        if i >= 6 and sum(week):
            sd = pstdev(week)
            # Bei völlig gleichen Tagen wäre der Wert unendlich, üblich ist eine Kappung.
            row["monotony"] = min(mean(week) / sd, 10) if sd else 10
            row["strain"] = sum(week) * row["monotony"]
        if i >= 7:
            row["ramp"] = ctl - out[-7]["ctl"]
        out.append(row)
    return out


def rolling(days, values, n, min_count):
    """Gleitender Mittelwert über n Kalendertage; fehlende Tage werden ausgelassen."""
    out = []
    for i in range(len(days)):
        w = [v for v in values[max(0, i - n + 1): i + 1] if v is not None]
        out.append(mean(w) if len(w) >= min_count else None)
    return out


def baseline(values, i, n=60, min_count=14):
    """Mittelwert und Streuung der n Tage vor Index i, ohne den Tag selbst."""
    w = [v for v in values[max(0, i - n): i] if v is not None]
    if len(w) < min_count:
        return None
    return mean(w), stdev(w)


# ---------- Recovery ----------

WEIGHTS = {"hrv": 0.40, "rhr": 0.25, "sleep": 0.35}


def recovery_series(days, daily, sleep_need_h=8.0):
    """Eigener Recovery-Score 0 bis 100 aus HRV, Ruhepuls und Schlaf.

    HRV und Ruhepuls werden gegen die eigene 60-Tage-Basis gestellt (50 = normal,
    eine Standardabweichung = 20 Punkte). Ohne HRV oder Ruhepuls gibt es keinen Score,
    bei einem fehlenden Teil werden die übrigen Gewichte hochgerechnet.
    """
    # rMSSD (Garmin) und SDNN (Apple) sind verschiedene Maße und werden nie gemischt.
    counts = {k: sum(1 for d in days if daily.get(d, {}).get(k) is not None)
              for k in ("hrv_rmssd", "hrv_sdnn")}
    kind = "hrv_rmssd" if counts["hrv_rmssd"] >= counts["hrv_sdnn"] else "hrv_sdnn"

    def col(metric):
        return [daily.get(d, {}).get(metric) for d in days]

    hrv, rhr, sleep = col(kind), col("rhr"), col("sleep_h")
    ln = [math.log(v) if v and v > 0 else None for v in hrv]
    hrv7 = rolling(days, ln, 7, 3)
    rows = []
    for i, day in enumerate(days):
        parts = {}
        base = baseline(ln, i)
        if ln[i] is not None and base:
            parts["hrv"] = clamp(50 + 20 * (ln[i] - base[0]) / max(base[1], 0.03))
        rbase = baseline(rhr, i)
        if rhr[i] is not None and rbase:
            parts["rhr"] = clamp(50 - 20 * (rhr[i] - rbase[0]) / max(rbase[1], 1.0))
        if sleep[i] is not None:
            parts["sleep"] = clamp(100 * sleep[i] / sleep_need_h)
        score = None
        if "hrv" in parts or "rhr" in parts:
            total = sum(WEIGHTS[k] for k in parts)
            score = sum(WEIGHTS[k] * v for k, v in parts.items()) / total
        nights = [s for s in sleep[max(0, i - 13): i + 1] if s is not None]
        rows.append({
            "date": day, "score": score, "parts": parts,
            "hrv": hrv[i], "hrv7": math.exp(hrv7[i]) if hrv7[i] is not None else None,
            # Normalbereich nach Plews: Mittelwert plus/minus halbe Standardabweichung.
            "hrv_low": math.exp(base[0] - 0.5 * base[1]) if base else None,
            "hrv_high": math.exp(base[0] + 0.5 * base[1]) if base else None,
            "rhr": rhr[i], "rhr_base": rbase[0] if rbase else None, "sleep_h": sleep[i],
            "sleep_debt": sum(max(0, sleep_need_h - s) for s in nights) if len(nights) >= 7 else None,
        })
    return rows, kind


def clamp(x, lo=0.0, hi=100.0):
    return max(lo, min(hi, x))


def bedtime_spread(bedtimes):
    """Streuung der Einschlafzeit in Minuten. Eingabe: Stunden relativ zu Mitternacht."""
    vals = [b for b in bedtimes if b is not None]
    return pstdev(vals) * 60 if len(vals) >= 5 else None


# ---------- Sportarten ----------

def decoupling(samples):
    """Aerobe Entkopplung in Prozent: Leistung (oder Tempo) je Pulsschlag, 1. gegen 2. Hälfte."""
    pts = [(o, h) for o, h in samples if o and h and o > 0 and h > 40]
    if len(pts) < 60:
        return None
    half = len(pts) // 2

    def ef(p):
        return mean(o for o, _ in p) / mean(h for _, h in p)
    first, second = ef(pts[:half]), ef(pts[half:])
    return (first - second) / first * 100


def downsample(series, points=500):
    """Mittelt Verläufe auf höchstens so viele Stützstellen. series: {name: liste}, Lücken bleiben None."""
    n = max((len(v) for v in series.values()), default=0)
    size = max(1, math.ceil(n / points))
    out = {}
    for key, values in series.items():
        groups = [[v for v in values[i:i + size] if v is not None] for i in range(0, n, size)]
        if any(groups):
            out[key] = [round(mean(g), 2) if g else None for g in groups]
    return out


def one_rep_max(weight, reps):
    """Epley. Über 12 Wiederholungen zu ungenau, dann kein Wert."""
    if not weight or not reps or reps > 12:
        return None
    return weight if reps == 1 else weight * (1 + reps / 30)


# ---------- Einordnung ----------

def load_target(history, score):
    """Spanne für die heutige Last, mit der ACWR zwischen 0,8 und 1,3 bleibt.

    history: Tageslasten bis gestern. Bei schwacher Erholung wird die Obergrenze gesenkt.
    """
    if len(history) < 27 or not sum(history[-27:]):
        return None
    week, month = sum(history[-6:]), sum(history[-27:])

    def solve(ratio):
        return max(0.0, (ratio * month / 4 - week) / (1 - ratio / 4))
    # Einzelne Riesentage wären rechnerisch erlaubt, aber kein sinnvoller Rat.
    low, high = solve(0.8), min(solve(1.3), 1.5 * max(history[-27:]))
    if score is not None and score < 35:
        high = min(high, 25)
    elif score is not None and score < 60:
        high *= 0.6
    return [min(low, high), high]


def group_difference(pairs, split):
    """Vergleicht Zielwerte oberhalb und unterhalb von split. None, wenn kein klarer Unterschied."""
    high = [y for x, y in pairs if x >= split]
    low = [y for x, y in pairs if x < split]
    if min(len(high), len(low)) < 15:
        return None
    error = math.sqrt(stdev(high) ** 2 / len(high) + stdev(low) ** 2 / len(low))
    diff = mean(high) - mean(low)
    # Aufeinanderfolgende Tage ähneln sich, deshalb eine strengere Schwelle als die üblichen 2.
    if not error or abs(diff) / error < 3:
        return None
    return {"diff": diff, "high": mean(high), "low": mean(low), "n": len(pairs)}
