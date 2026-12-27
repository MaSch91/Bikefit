"""Startet start.py wie ein Mensch: zweimal hintereinander in einem leeren Ordner. Wird von GitHub auf Windows, Mac und Linux ausgeführt."""
import json
import os
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BASE = "http://127.0.0.1:8799"


def call(path, body=None, cookie=None):
    req = urllib.request.Request(BASE + path, json.dumps(body).encode() if body else None,
                                 {"Content-Type": "application/json", "Cookie": cookie or ""})
    return urllib.request.urlopen(req, timeout=10)


with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as home:
    env = {**os.environ, "SPORT_MONITOR_HOME": str(Path(home) / "Mein Sport ü"), "PORT": "8799", "BROWSER": "true", "PYTHONUTF8": "1"}
    key = None
    for attempt in ("erster", "zweiter"):
        t = time.time()
        p = subprocess.Popen([sys.executable, ROOT / "start.py"], env={**env, "APP_PASSWORD": "test-passwort-ä"} if not key else env,
                             start_new_session=True)
        try:
            while True:
                assert p.poll() is None and time.time() - t < 240, "nicht gestartet"
                try:
                    call("/api/health")
                    break
                except OSError:
                    time.sleep(.5)
            r = call("/api/login", {"password": "test-passwort-ä"})
            cookie = r.headers["Set-Cookie"]
            assert "secure" not in cookie.lower().split("; ")
            state = json.load(call("/api/state", cookie=cookie.split(";")[0]))
            assert key in (None, state["apple"]["token"]), "Daten verloren"
            key = state["apple"]["token"]
            assert call("/app.js").headers["Content-Type"].startswith("text/javascript")
            print(f"{attempt} Start in Ordnung nach {time.time() - t:.0f} s", flush=True)
        finally:
            if os.name == "nt":
                subprocess.run(["taskkill", "/F", "/T", "/PID", str(p.pid)], capture_output=True)
            else:
                os.killpg(p.pid, 2)
            p.wait(20)
            time.sleep(1)
