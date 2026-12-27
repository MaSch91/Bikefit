"""SQLite-Speicher. Jeder Wert behält seine Quelle, zusammengeführt wird erst beim Lesen."""
import json
import sqlite3
from contextlib import contextmanager
from pathlib import Path

SCHEMA = """
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS daily(
  date TEXT, source TEXT, metric TEXT, value REAL NOT NULL,
  PRIMARY KEY(date, source, metric));
CREATE TABLE IF NOT EXISTS samples(
  metric TEXT, ts TEXT, device TEXT, value REAL NOT NULL,
  PRIMARY KEY(metric, ts, device));
CREATE TABLE IF NOT EXISTS sleep_segments(
  device TEXT, start TEXT, end TEXT, stage TEXT,
  PRIMARY KEY(device, start, end, stage));
CREATE TABLE IF NOT EXISTS activities(
  source TEXT, ext_id TEXT, start_utc REAL NOT NULL, start_local TEXT NOT NULL,
  sport TEXT NOT NULL, name TEXT, duration REAL NOT NULL, data TEXT NOT NULL,
  detail TEXT,
  PRIMARY KEY(source, ext_id));
CREATE INDEX IF NOT EXISTS ix_act_start ON activities(start_utc);
CREATE TABLE IF NOT EXISTS streams(
  source TEXT, ext_id TEXT, data TEXT NOT NULL, PRIMARY KEY(source, ext_id));
CREATE TABLE IF NOT EXISTS habit_log(date TEXT, habit TEXT, PRIMARY KEY(date, habit));
CREATE TABLE IF NOT EXISTS thresholds(
  valid_from TEXT PRIMARY KEY, ftp REAL, lthr REAL, max_hr REAL,
  run_pace REAL, swim_css REAL, origin TEXT NOT NULL DEFAULT 'manuell');
"""

# Garmin zuerst: Apple Health enthält oft nur eine Kopie der Garmin-Werte.
SOURCE_PRIORITY = {"garmin": 0, "apple": 1}


class DB:
    def __init__(self, path: Path):
        path.parent.mkdir(parents=True, exist_ok=True)
        self.path = path
        with self.conn() as c:
            c.execute("PRAGMA journal_mode=WAL")
            c.executescript(SCHEMA)
        path.chmod(0o600)

    @contextmanager
    def conn(self):
        c = sqlite3.connect(self.path, timeout=30)
        c.row_factory = sqlite3.Row
        try:
            with c:
                yield c
        finally:
            c.close()

    def get(self, key, default=None):
        with self.conn() as c:
            row = c.execute("SELECT value FROM settings WHERE key=?", (key,)).fetchone()
        return json.loads(row[0]) if row else default

    def set(self, key, value):
        with self.conn() as c:
            c.execute("INSERT OR REPLACE INTO settings VALUES(?,?)", (key, json.dumps(value)))

    def delete(self, key):
        with self.conn() as c:
            c.execute("DELETE FROM settings WHERE key=?", (key,))

    def put_daily(self, source, rows):
        """rows: Iterable von (datum, metrik, wert); None wird übersprungen."""
        clean = [(d, source, m, float(v)) for d, m, v in rows if v is not None]
        with self.conn() as c:
            c.executemany("INSERT OR REPLACE INTO daily VALUES(?,?,?,?)", clean)
        return len(clean)

    def put_activity(self, source, a):
        """Speichert eine Aktivität. Bereits geladene Details bleiben erhalten."""
        with self.conn() as c:
            c.execute(
                """INSERT INTO activities(source,ext_id,start_utc,start_local,sport,name,duration,data)
                   VALUES(?,?,?,?,?,?,?,?)
                   ON CONFLICT(source,ext_id) DO UPDATE SET start_utc=excluded.start_utc,
                     start_local=excluded.start_local, sport=excluded.sport, name=excluded.name,
                     duration=excluded.duration, data=excluded.data""",
                (source, a["ext_id"], a["start_utc"], a["start_local"], a["sport"],
                 a.get("name"), a["duration"], json.dumps(a["data"])))

    def daily(self):
        """{datum: {metrik: wert}}, pro Tag und Metrik gewinnt die bevorzugte Quelle."""
        out = {}
        with self.conn() as c:
            rows = c.execute("SELECT * FROM daily").fetchall()
        for r in sorted(rows, key=lambda r: SOURCE_PRIORITY.get(r["source"], 9), reverse=True):
            out.setdefault(r["date"], {})[r["metric"]] = r["value"]
        return out

    def activities(self):
        """Alle Aktivitäten ohne Doppelungen, älteste zuerst."""
        with self.conn() as c:
            rows = [dict(r) for r in c.execute(
                "SELECT a.*, s.data IS NOT NULL AND s.data != '{}' AS stream FROM activities a "
                "LEFT JOIN streams s ON s.source = a.source AND s.ext_id = a.ext_id")]
        for r in rows:
            r["data"] = json.loads(r["data"])
            r["detail"] = json.loads(r["detail"]) if r["detail"] else None
        return dedupe(rows)

    def put_stream(self, source, ext_id, data):
        with self.conn() as c:
            c.execute("INSERT OR REPLACE INTO streams VALUES(?,?,?)", (source, ext_id, json.dumps(data)))

    def stream(self, source, ext_id):
        with self.conn() as c:
            row = c.execute("SELECT data FROM streams WHERE source=? AND ext_id=?", (source, ext_id)).fetchone()
        return json.loads(row[0]) if row else None

    def habit_log(self):
        """{datum: [gewohnheit, ...]} mit allen gesetzten Haken."""
        out = {}
        with self.conn() as c:
            for d, name in c.execute("SELECT date, habit FROM habit_log ORDER BY date"):
                out.setdefault(d, []).append(name)
        return out

    def thresholds(self):
        with self.conn() as c:
            return [dict(r) for r in c.execute("SELECT * FROM thresholds ORDER BY valid_from")]


def dedupe(rows):
    """Überlappen zwei Einheiten zu über 50 % der kürzeren, zählt nur eine.

    Garmin gegen Garmin wird nicht verglichen, in Apple Health dagegen schreiben oft
    mehrere Apps dieselbe Einheit. Dort gewinnt die längere Aufzeichnung.
    """
    kept = []
    for r in sorted(rows, key=lambda r: (SOURCE_PRIORITY.get(r["source"], 9), -r["duration"])):
        end = r["start_utc"] + r["duration"]
        double = False
        for k in kept:
            if k["source"] == r["source"] == "garmin":
                continue
            overlap = min(end, k["start_utc"] + k["duration"]) - max(r["start_utc"], k["start_utc"])
            if overlap > 0.5 * max(1, min(r["duration"], k["duration"])):
                double = True
                break
        if not double:
            kept.append(r)
    return sorted(kept, key=lambda r: r["start_utc"])
