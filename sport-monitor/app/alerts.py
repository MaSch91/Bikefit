"""Frühwarnung: wenige klare Regeln über die letzten Tage, jede mit Begründung."""
from datetime import date, timedelta
from statistics import mean, median


def streak(rows, hit):
    """Wie viele Tage bis heute die Bedingung ohne Unterbrechung gilt."""
    n = 0
    for r in reversed(rows):
        if not hit(r):
            break
        n += 1
    return n


def hrv_days(rows):
    return streak(rows, lambda r: r["hrv7"] is not None and r["hrv_low"] is not None and r["hrv7"] < r["hrv_low"])


def rhr_rise(rows):
    """Mittel der letzten drei Messungen über der Basis, None ohne genug Werte."""
    last = [r for r in rows[-4:] if r["rhr"] is not None and r["rhr_base"] is not None][-3:]
    return mean(r["rhr"] - r["rhr_base"] for r in last) if len(last) == 3 else None


def easy_drift(acts, sport, today):
    """Veränderung von Tempo oder Leistung je Pulsschlag in lockeren Einheiten, in Prozent.

    Letzte 14 Tage gegen die 42 Tage davor. Harte Einheiten bleiben außen vor.
    """
    recent, before = (today - timedelta(days=14)).isoformat(), (today - timedelta(days=56)).isoformat()
    easy = [a for a in acts if a["sport"] == sport and a["ef"] and a["factor"] and a["factor"] < 0.86]
    new = [a["ef"] for a in easy if a["date"] > recent]
    old = [a["ef"] for a in easy if before < a["date"] <= recent]
    if len(new) < 3 or len(old) < 5:
        return None
    return (median(new) / median(old) - 1) * 100


def best_power(acts, today):
    """Neue Jahresbestwerte über 5 und 20 Minuten aus den letzten 7 Tagen."""
    week, year = (today - timedelta(days=7)).isoformat(), (today - timedelta(days=365)).isoformat()
    out = []
    for sec in ("300", "1200"):
        new, old = {}, []
        for a in acts:
            w = {str(k): v for k, v in (a["curve"] or {}).items()}.get(sec)
            if not w or a["date"] <= year:
                continue
            if a["date"] > week:
                new[w] = a["date"]
            else:
                old.append(w)
        if new and len(old) >= 10 and max(new) > max(old):
            out.append((int(sec) // 60, max(new), max(old), new[max(new)]))
    return out


def number(v, digits=0):
    return f"{v:.{digits}f}".replace(".", ",")


def find(rows, acts, sleep_need):
    """Liste aus {level: warn|watch|good, tab, title, text}. Dringendes zuerst."""
    if not rows:
        return []
    now, today, out = rows[-1], date.fromisoformat(rows[-1]["date"]), []

    def add(level, tab, title, text):
        out.append({"level": level, "tab": tab, "title": title, "text": text})

    low, rise = hrv_days(rows), rhr_rise(rows)
    if low >= 3 and rise is not None and rise >= 3:
        add("warn", "erholung", "HRV niedrig und Ruhepuls erhöht",
            f"Deine HRV liegt seit {low} Tagen unter dem Normalbereich, dein Ruhepuls {number(rise)} Schläge über der Basis. "
            "Das passt zu Überlastung oder einem beginnenden Infekt. Plane heute Ruhe oder sehr lockere Bewegung.")
    elif low >= 3:
        add("warn", "erholung", f"HRV seit {low} Tagen niedrig",
            "Der 7-Tage-Schnitt liegt unter deinem Normalbereich. Verschiebe harte Einheiten, bis er zurück ist.")
    elif rise is not None and rise >= 3:
        add("warn", "erholung", f"Ruhepuls {number(rise)} Schläge über deiner Basis",
            "Das gilt für die letzten drei Messungen. Trainiere locker und achte auf Anzeichen für einen Infekt.")

    if now["acwr"] and now["acwr"] > 1.3:
        add("warn" if now["acwr"] > 1.5 else "watch", "belastung", "Last schnell gestiegen",
            f"Die letzten 7 Tage lagen beim {number(now['acwr'], 2)}-Fachen deines Monatsschnitts. Halte die nächsten Tage kürzer.")
    if now["form"] is not None and now["form"] < -30:
        add("warn", "belastung", f"Form bei {number(now['form'])}".replace("-", "−"),
            "Deine Ermüdung liegt weit über deiner Fitness. Plane eine Entlastungswoche ein.")
    if now["monotony"] and now["monotony"] > 2:
        add("watch", "belastung", "Wenig Abwechslung in der Last",
            f"Die Monotonie liegt bei {number(now['monotony'], 1)}. Mach lockere Tage lockerer oder nimm einen Ruhetag.")

    nights = [r["sleep_h"] for r in rows[-3:] if r["sleep_h"] is not None]
    if len(nights) == 3 and mean(nights) < sleep_need - 1.25:
        minutes = round((sleep_need - mean(nights)) * 60)
        add("watch", "erholung", "Drei kurze Nächte hintereinander",
            f"Im Schnitt fehlten {minutes // 60}:{minutes % 60:02d} h pro Nacht. Heute früher ins Bett bringt mehr als eine Zusatzeinheit.")

    for sport, what in (("run", "Tempo beim Laufen"), ("ride", "Leistung auf dem Rad")):
        drift = easy_drift(acts, sport, today)
        if drift is not None and drift <= -4:
            add("watch", f"sport/{sport}", f"Weniger {what} bei gleichem Puls",
                f"Deine lockeren Einheiten der letzten 14 Tage waren {number(-drift, 1)} % weniger effizient als in den sechs Wochen davor. "
                "Mögliche Gründe sind Ermüdung, Hitze oder ein Infekt.")
        elif drift is not None and drift >= 4:
            add("good", f"sport/{sport}", f"Mehr {what} bei gleichem Puls",
                f"Deine lockeren Einheiten der letzten 14 Tage waren {number(drift, 1)} % effizienter als in den sechs Wochen davor.")
    for minutes, new, old, _ in best_power(acts, today):
        add("good", "sport/ride", f"Neue Jahresbestleistung über {minutes} Minuten",
            f"{number(new)} Watt, bisher waren es {number(old)}.")
    order = {"warn": 0, "watch": 1, "good": 2}
    return sorted(out, key=lambda a: order[a["level"]])
