"""Konfiguration über Umgebungsvariablen. Ohne Passwort und Schlüssel startet die App nicht."""
import os
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class Config:
    password: str
    secret_key: str
    data_dir: Path
    timezone: str
    cookie_secure: bool = True
    demo: bool = False
    sync_hours: float = 3
    backfill_days: int = 365
    max_upload_mb: int = 2048

    @property
    def db_path(self) -> Path:
        return self.data_dir / ("demo.db" if self.demo else "sport.db")


def load() -> Config:
    env = os.environ
    password, secret = env.get("APP_PASSWORD", ""), env.get("SECRET_KEY", "")
    if len(password) < 10:
        raise SystemExit("APP_PASSWORD fehlt oder ist kürzer als 10 Zeichen.")
    if len(secret) < 32:
        raise SystemExit("SECRET_KEY fehlt oder ist kürzer als 32 Zeichen (openssl rand -hex 32).")
    return Config(
        password=password,
        secret_key=secret,
        data_dir=Path(env.get("DATA_DIR", "./data")),
        timezone=env.get("TIMEZONE", "Europe/Berlin"),
        cookie_secure=env.get("COOKIE_SECURE", "1") != "0",
        demo=env.get("DEMO", "0") == "1",
        sync_hours=float(env.get("SYNC_HOURS", "3")),
        backfill_days=int(env.get("BACKFILL_DAYS", "365")),
        max_upload_mb=int(env.get("MAX_UPLOAD_MB", "2048")),
    )
