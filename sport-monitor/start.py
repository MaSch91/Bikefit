"""Startet den Sport-Monitor auf diesem Rechner und öffnet ihn im Browser.

Beim ersten Mal werden die nötigen Pakete geladen und ein Passwort festgelegt. Alles Persönliche
liegt im Ordner SportMonitor im Benutzerverzeichnis und übersteht so ein Update des Programms.
"""
import getpass
import hashlib
import json
import os
import secrets
import socket
import subprocess
import sys
import threading
import time
import urllib.request
import venv
import webbrowser
from pathlib import Path

HERE = Path(__file__).resolve().parent
HOME = Path(os.environ.get("SPORT_MONITOR_HOME") or Path.home() / "SportMonitor")
PORT = int(os.environ.get("PORT", "8765"))
URL = f"http://localhost:{PORT}"


def running():
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{PORT}/api/health", timeout=2) as r:
            return json.load(r) == {"ok": True}
    except (OSError, ValueError):
        return False


def packages():
    """Eigene Python-Umgebung. Neu installiert wird nur, wenn sich die Paketliste ändert."""
    env, wanted = HOME / "programm", hashlib.sha256((HERE / "requirements.txt").read_bytes()).hexdigest()
    python = env / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
    mark = env / "stand.txt"
    if not (python.exists() and mark.exists() and mark.read_text() == wanted):
        print("Pakete werden geladen, das dauert beim ersten Mal ein bis zwei Minuten …", flush=True)
        venv.create(env, with_pip=True, clear=True)
        subprocess.run([python, "-m", "pip", "install", "-q", "--disable-pip-version-check",
                        "-r", HERE / "requirements.txt"], check=True)
        mark.write_text(wanted)
    return python


def ask_password():
    print("Lege ein Passwort für die Anmeldung fest, mindestens 10 Zeichen. Beim Tippen bleibt es unsichtbar.")
    while True:
        first = getpass.getpass("Passwort: ")
        if len(first) < 10:
            print("Das ist zu kurz.")
        elif getpass.getpass("Noch einmal: ") != first:
            print("Die beiden Eingaben sind verschieden.")
        else:
            return first


def settings():
    path = HOME / "einstellungen.json"
    if path.exists():
        return json.loads(path.read_text(encoding="utf-8"))
    values = {"APP_PASSWORD": os.environ.get("APP_PASSWORD") or ask_password(), "SECRET_KEY": secrets.token_hex(32)}
    path.touch(mode=0o600)
    path.write_text(json.dumps(values, indent=2), encoding="utf-8")
    return values


def open_when_ready():
    for _ in range(120):
        if running():
            print(f"\nDer Sport-Monitor läuft: {URL}\nZum Beenden dieses Fenster schließen oder Strg+C drücken.\n", flush=True)
            webbrowser.open(URL)
            return
        time.sleep(.5)


def main():
    if sys.version_info < (3, 12):
        sys.exit("Bitte Python 3.12 oder neuer installieren: https://www.python.org/downloads/")
    if running():
        print(f"Der Sport-Monitor läuft schon: {URL}")
        webbrowser.open(URL)
        return
    with socket.socket() as s:
        if s.connect_ex(("127.0.0.1", PORT)) == 0:
            sys.exit(f"Port {PORT} ist von einem anderen Programm belegt.")
    HOME.mkdir(parents=True, exist_ok=True)
    python = packages()
    # Secure-Cookies aus, weil lokal kein HTTPS läuft. Erreichbar ist die App nur von diesem Rechner.
    env = {**os.environ, **settings(), "DATA_DIR": str(HOME / "daten"), "COOKIE_SECURE": "0", "PYTHONUTF8": "1"}
    threading.Thread(target=open_when_ready, daemon=True).start()
    server = subprocess.Popen([python, "-m", "uvicorn", "app.main:create_app", "--factory", "--host", "127.0.0.1",
                               "--port", str(PORT), "--log-level", "warning"], cwd=HERE, env=env)
    try:
        code = server.wait()
    except KeyboardInterrupt:
        server.wait()
        return
    if code:
        sys.exit(f"Der Sport-Monitor wurde mit Fehler {code} beendet.")


if __name__ == "__main__":
    try:
        main()
    except subprocess.CalledProcessError:
        print("Die Pakete ließen sich nicht laden. Bitte Internetverbindung prüfen und neu starten.")
        sys.exit(1)
    except SystemExit as e:
        # Bei Doppelklick unter Windows verschwände die Meldung sonst sofort.
        if e.code and os.name == "nt" and sys.stdin and sys.stdin.isatty():
            print(e.code)
            input("Mit Enter schließen.")
        raise
