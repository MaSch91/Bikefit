"""Webserver: Anmeldung, Schnittstellen, Hintergrundabgleich."""
import asyncio
import contextlib
import hashlib
import hmac
import json
import logging
import mimetypes
import os
import secrets
import tempfile
import threading
import time
from datetime import date, datetime
from pathlib import Path
from typing import Annotated, Literal
from zipfile import BadZipFile
from zoneinfo import ZoneInfo

from defusedxml.common import DefusedXmlException
from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.concurrency import run_in_threadpool
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.staticfiles import StaticFiles
from garminconnect import (GarminConnectAuthenticationError, GarminConnectConnectionError,
                           GarminConnectTooManyRequestsError)
from pydantic import BaseModel, Field, StringConstraints
from xml.etree.ElementTree import ParseError

from . import analysis, apple, config
from .db import DB
from .garmin import GarminSync

log = logging.getLogger("sport")
STATIC = Path(__file__).parent / "static"
SESSION_DAYS = 30
PUSH_LIMIT = 100 * 1024 * 1024
OPEN_PATHS = {"/api/login", "/api/ingest/apple", "/api/health"}


class Login(BaseModel):
    password: str = Field(max_length=500)


class GarminLogin(BaseModel):
    email: str = Field(min_length=3, max_length=200)
    password: str = Field(min_length=1, max_length=200)


class Mfa(BaseModel):
    code: str = Field(pattern=r"^\s*\d{4,8}\s*$")


class Thresholds(BaseModel):
    valid_from: date
    ftp: float | None = Field(None, ge=50, le=600)
    lthr: float | None = Field(None, ge=80, le=220)
    max_hr: float | None = Field(None, ge=100, le=230)
    run_pace: float | None = Field(None, ge=120, le=900)
    swim_css: float | None = Field(None, ge=45, le=300)


class Goal(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    date: date
    sport: Literal["run", "ride", "swim", "tri"]
    km: float | None = Field(None, gt=0, le=1000)
    target_s: float | None = Field(None, ge=30, le=200 * 3600)
    best_s: float | None = Field(None, ge=30, le=200 * 3600)
    target_ctl: float | None = Field(None, ge=5, le=250)


class Habits(BaseModel):
    names: list[Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=40)]] = Field(max_length=6)


class Tick(BaseModel):
    date: date
    habit: str = Field(max_length=40)
    done: bool


class SleepNeed(BaseModel):
    hours: float = Field(ge=5, le=11)


# Windows meldet je nach Registrierung text/plain, dann verweigert der Browser die Module.
mimetypes.add_type("text/javascript", ".js")


def create_app(cfg=None, garmin_factory=None):
    cfg = cfg or config.load()
    db = DB(cfg.db_path)
    garmin = GarminSync(db, cfg, garmin_factory) if garmin_factory else GarminSync(db, cfg)
    if not db.get("ingest_token"):
        db.set("ingest_token", secrets.token_urlsafe(32))
    if cfg.demo:
        from . import demo
        demo.seed(db, datetime.now(ZoneInfo(cfg.timezone)).date())
    failures = []
    import_state = {"running": False, "result": None, "error": None}

    async def loop():
        while True:
            if garmin.due():
                await run_in_threadpool(garmin.sync)
            # Kurzer Takt mit Blick auf die Uhr, damit es nach dem Ruhezustand des Rechners gleich weitergeht.
            await asyncio.sleep(60)

    @contextlib.asynccontextmanager
    async def lifespan(_):
        task = None if cfg.demo else asyncio.create_task(loop())
        yield
        if task:
            task.cancel()

    app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
    app.add_middleware(GZipMiddleware, minimum_size=2000)
    app.state.db, app.state.garmin = db, garmin

    # ---------- Sitzung ----------

    # Das Passwort steckt im Schlüssel, ein neues Passwort meldet also alle Geräte ab.
    session_key = hashlib.sha256(f"session:{cfg.secret_key}:{cfg.password}".encode()).digest()

    def sign(expires):
        return hmac.new(session_key, str(expires).encode(), hashlib.sha256).hexdigest()

    def valid(cookie):
        expires, _, mac = (cookie or "").partition(".")
        return expires.isascii() and expires.isdigit() and int(expires) > time.time() \
            and hmac.compare_digest(mac.encode(), sign(expires).encode())

    @app.middleware("http")
    async def guard(request: Request, call_next):
        path = request.url.path
        if path.startswith("/api/") and path not in OPEN_PATHS and not valid(request.cookies.get("session")):
            response = Response('{"detail":"Bitte anmelden."}', 401, media_type="application/json")
        else:
            response = await call_next(request)
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; "
            "frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["Cache-Control"] = "no-store" if path.startswith("/api/") else "no-cache"
        if cfg.cookie_secure:
            response.headers["Strict-Transport-Security"] = "max-age=31536000"
        return response

    def no_demo():
        if cfg.demo:
            raise HTTPException(409, "In der Demo nicht verfügbar.")

    @app.get("/api/health")
    def health():
        return {"ok": True}

    @app.post("/api/login")
    def login(body: Login, response: Response):
        now = time.time()
        failures[:] = [t for t in failures if now - t < 900]
        if len(failures) >= 10:
            raise HTTPException(429, "Zu viele Versuche. Bitte 15 Minuten warten.")
        if not hmac.compare_digest(body.password.encode(), cfg.password.encode()):
            failures.append(now)
            raise HTTPException(401, "Das Passwort stimmt nicht.")
        expires = int(now + SESSION_DAYS * 86400)
        response.set_cookie("session", f"{expires}.{sign(expires)}", max_age=SESSION_DAYS * 86400,
                            httponly=True, secure=cfg.cookie_secure, samesite="strict")
        return {"ok": True}

    @app.post("/api/logout")
    def logout(response: Response):
        response.delete_cookie("session")
        return {"ok": True}

    # ---------- Auswertung ----------

    @app.get("/api/dashboard")
    def dashboard():
        return analysis.dashboard(db, datetime.now(ZoneInfo(cfg.timezone)).date())

    @app.get("/api/stream/{source}/{ext_id}")
    def stream(source: str, ext_id: str):
        return db.stream(source, ext_id) or {}

    @app.get("/api/state")
    def state():
        with db.conn() as c:
            counts = {r[0]: r[1] for r in c.execute("SELECT source, COUNT(*) FROM activities GROUP BY source")}
            nights = {r[0]: r[1] for r in c.execute(
                "SELECT source, COUNT(*) FROM daily WHERE metric='sleep_h' GROUP BY source")}
            last_apple = c.execute("SELECT MAX(date) FROM daily WHERE source='apple'").fetchone()[0]
        return {"demo": cfg.demo, "garmin": garmin.status(), "thresholds": db.thresholds(),
                "sleep_need": db.get("sleep_need", 8.0), "activities": counts, "nights": nights,
                "apple": {"last_day": last_apple, "last_push": db.get("last_push"),
                          "token": db.get("ingest_token"), "import": import_state}}

    # ---------- Garmin ----------

    def garmin_errors(fn, *args):
        try:
            return fn(*args)
        except GarminConnectAuthenticationError:
            raise HTTPException(400, "Garmin hat die Anmeldung abgelehnt. Bitte Zugangsdaten oder Code prüfen.")
        except GarminConnectTooManyRequestsError:
            raise HTTPException(429, "Garmin blockt gerade weitere Anmeldungen. Bitte später erneut versuchen.")
        except GarminConnectConnectionError:
            raise HTTPException(502, "Garmin ist gerade nicht erreichbar.")

    def start_sync():
        threading.Thread(target=garmin.sync, daemon=True).start()

    @app.post("/api/garmin/connect")
    def garmin_connect(body: GarminLogin):
        no_demo()
        mfa = garmin_errors(garmin.connect, body.email, body.password)
        if not mfa:
            start_sync()
        return {"mfa": mfa}

    @app.post("/api/garmin/mfa")
    def garmin_mfa(body: Mfa):
        no_demo()
        garmin_errors(garmin.confirm, body.code.strip())
        start_sync()
        return {"ok": True}

    @app.post("/api/garmin/sync")
    def garmin_sync():
        no_demo()
        start_sync()
        return {"ok": True}

    @app.post("/api/garmin/disconnect")
    def garmin_disconnect():
        no_demo()
        garmin.disconnect()
        return {"ok": True}

    # ---------- Apple Health ----------

    @app.post("/api/ingest/apple")
    async def ingest(request: Request):
        given = request.headers.get("authorization", "").removeprefix("Bearer ").strip()
        if not hmac.compare_digest(given.encode(), db.get("ingest_token").encode()):
            raise HTTPException(401, "Token ungültig.")
        no_demo()
        body = bytearray()
        async for part in request.stream():
            body += part
            if len(body) > PUSH_LIMIT:
                raise HTTPException(413, "Push zu groß.")
        try:
            result = await run_in_threadpool(lambda: apple.import_push(db, json.loads(body)))
        except (ValueError, KeyError, TypeError, AttributeError) as e:
            log.warning("Apple-Push abgelehnt: %r", e)
            raise HTTPException(422, "Das Format wurde nicht erkannt.")
        db.set("last_push", datetime.now(ZoneInfo(cfg.timezone)).isoformat(timespec="seconds"))
        return result

    @app.post("/api/apple/token")
    def new_token():
        no_demo()
        db.set("ingest_token", secrets.token_urlsafe(32))
        return {"token": db.get("ingest_token")}

    def run_import(path):
        try:
            import_state["result"] = apple.import_export(db, path)
        except apple.BadFile as e:
            import_state["error"] = str(e)
        except (ParseError, BadZipFile, DefusedXmlException):
            import_state["error"] = "Die Datei ist beschädigt oder kein Export aus Apple Health."
        except Exception:
            log.exception("Apple-Import fehlgeschlagen")
            import_state["error"] = "Import fehlgeschlagen. Details stehen im Server-Log."
        finally:
            os.unlink(path)
            import_state["running"] = False

    @app.put("/api/apple/export")
    async def upload(request: Request):
        no_demo()
        if import_state["running"]:
            raise HTTPException(409, "Es läuft bereits ein Import.")
        import_state.update(running=True, result=None, error=None)
        fd, path = tempfile.mkstemp(dir=cfg.data_dir, suffix=".upload")
        try:
            size = 0
            with os.fdopen(fd, "wb") as f:
                async for part in request.stream():
                    size += len(part)
                    if size > cfg.max_upload_mb * 1024 * 1024:
                        raise HTTPException(413, "Die Datei ist zu groß.")
                    f.write(part)
        except BaseException:
            os.unlink(path)
            import_state["running"] = False
            raise
        threading.Thread(target=run_import, args=(path,), daemon=True).start()
        return {"ok": True}

    # ---------- Ziel und Gewohnheiten ----------
    # In der Demo erlaubt: Sie hat eine eigene Datenbank, so lässt sich alles ausprobieren.

    @app.post("/api/goal")
    def save_goal(body: Goal):
        db.set("goal", body.model_dump(mode="json"))
        return {"ok": True}

    @app.delete("/api/goal")
    def delete_goal():
        db.delete("goal")
        return {"ok": True}

    @app.post("/api/habits")
    def save_habits(body: Habits):
        db.set("habits", list(dict.fromkeys(body.names)))
        return {"ok": True}

    @app.post("/api/habits/tick")
    def tick(body: Tick):
        if body.habit not in db.get("habits", []):
            raise HTTPException(404, "Diese Gewohnheit gibt es nicht mehr.")
        with db.conn() as c:
            if body.done:
                c.execute("INSERT OR IGNORE INTO habit_log VALUES(?,?)", (body.date.isoformat(), body.habit))
            else:
                c.execute("DELETE FROM habit_log WHERE date=? AND habit=?", (body.date.isoformat(), body.habit))
        return {"ok": True}

    # ---------- Einstellungen ----------

    @app.post("/api/thresholds")
    def save_thresholds(body: Thresholds):
        no_demo()
        values = body.model_dump()
        if not any(v for k, v in values.items() if k != "valid_from"):
            raise HTTPException(422, "Bitte mindestens einen Wert eintragen.")
        with db.conn() as c:
            c.execute("""INSERT OR REPLACE INTO thresholds(valid_from,ftp,lthr,max_hr,run_pace,swim_css,origin)
                         VALUES(?,?,?,?,?,?,'manuell')""",
                      (body.valid_from.isoformat(), body.ftp, body.lthr, body.max_hr, body.run_pace, body.swim_css))
        return {"ok": True}

    @app.delete("/api/thresholds/{valid_from}")
    def delete_thresholds(valid_from: date):
        no_demo()
        with db.conn() as c:
            c.execute("DELETE FROM thresholds WHERE valid_from=?", (valid_from.isoformat(),))
        return {"ok": True}

    @app.post("/api/sleep-need")
    def sleep_need(body: SleepNeed):
        no_demo()
        db.set("sleep_need", body.hours)
        return {"ok": True}

    app.mount("/", StaticFiles(directory=STATIC, html=True))
    return app
