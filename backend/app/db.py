"""SQLAlchemy 2.0 engine + FastAPI session dependency (PostGIS-ready)."""
from __future__ import annotations

from collections.abc import Iterator

import geoalchemy2  # noqa: F401  (registers Geometry types / ST_* functions with SQLAlchemy)
from sqlalchemy import create_engine
from sqlalchemy.engine import Engine, make_url
from sqlalchemy.orm import Session, sessionmaker

from .config import get_settings


def make_engine(url: str) -> Engine:
    connect_args: dict = {}
    if make_url(url).drivername == "postgresql+psycopg":
        # Disable server-side prepared statements so the same URL also works through
        # Supabase's pgbouncer pooler (transaction mode). No measurable cost for this workload.
        connect_args["prepare_threshold"] = None
    return create_engine(url, pool_pre_ping=True, connect_args=connect_args)


engine: Engine = make_engine(get_settings().database_url)
SessionLocal = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)


def get_db() -> Iterator[Session]:
    """FastAPI dependency: one session per request. Connects lazily on first query."""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
