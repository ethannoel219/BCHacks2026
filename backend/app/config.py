"""Application settings, loaded from environment variables / `.env`."""
from __future__ import annotations

from functools import lru_cache
from pathlib import Path

from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

REPO_ROOT = Path(__file__).resolve().parents[2]

# Matches Vercel preview/production deployments, e.g. https://second-life-git-feat-x-team.vercel.app
DEFAULT_VERCEL_REGEX = r"https://([a-z0-9-]+\.)*vercel\.app"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        # Later files win; real environment variables always win over both.
        env_file=(REPO_ROOT / ".env", REPO_ROOT / "backend" / ".env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    # e.g. postgresql+psycopg://user:pass@db:5432/postgres  (local PostGIS container or Supabase)
    database_url: str
    # Comma-separated list of allowed browser origins. Use "*" to allow everything.
    cors_origins: str = "http://localhost:5173"
    # Extra regex for preview deployments. Set CORS_ORIGIN_REGEX="" to disable.
    cors_origin_regex: str = DEFAULT_VERCEL_REGEX

    @field_validator("database_url")
    @classmethod
    def _use_psycopg3_driver(cls, v: str) -> str:
        # Supabase/Heroku-style URLs ("postgres://", "postgresql://") would make SQLAlchemy
        # look for psycopg2. We ship psycopg 3, so pin the driver explicitly.
        for prefix in ("postgres://", "postgresql://"):
            if v.startswith(prefix):
                return "postgresql+psycopg://" + v[len(prefix):]
        return v

    @property
    def cors_origin_list(self) -> list[str]:
        # Browsers send Origin without a trailing slash, so normalise "http://x.com/" -> "http://x.com".
        return [o.strip().rstrip("/") for o in self.cors_origins.split(",") if o.strip()]


@lru_cache
def get_settings() -> Settings:
    return Settings()  # type: ignore[call-arg]
