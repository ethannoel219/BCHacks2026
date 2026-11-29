"""Test fixtures. DB-backed tests need DATABASE_URL (env or .env) to point at a PostGIS database;
they are skipped if it isn't reachable. Each test runs in a transaction that is rolled back."""
from __future__ import annotations

import pytest
from fastapi.testclient import TestClient
from geoalchemy2.shape import from_shape
from shapely.geometry import LineString, MultiLineString
from sqlalchemy import text
from sqlalchemy.orm import Session

from BCHacks2026.backend.app.database import engine, get_db
from BCHacks2026.backend.app.main2 import app
from backend.app.models import RoadSegment
from backend.etl.load_roads import ensure_schema

TEST_LAYER = "pytest_layer"
# Test roads live in the empty Pacific so they never collide with real/sample data.
TEST_BBOX = {"min_lon": -150.0, "min_lat": 10.0, "max_lon": -149.0, "max_lat": 11.0}


class _ForbiddenSession:
    """Stands in for the DB in tests that must fail validation *before* touching it."""

    def __getattr__(self, name):
        raise AssertionError("database was used, but the request should have been rejected earlier")

    def close(self):
        pass


@pytest.fixture
def client_nodb():
    def _override():
        yield _ForbiddenSession()

    app.dependency_overrides[get_db] = _override
    yield TestClient(app)
    app.dependency_overrides.clear()


@pytest.fixture(scope="session")
def _schema():
    try:
        with engine.connect() as conn:
            conn.execute(text("SELECT 1"))
    except Exception as exc:  # noqa: BLE001
        pytest.skip(f"database not reachable: {exc}")
    ensure_schema(engine)


@pytest.fixture
def db_session(_schema):
    conn = engine.connect()
    outer = conn.begin()
    session = Session(bind=conn, join_transaction_mode="create_savepoint", autoflush=False)
    yield session
    session.close()
    outer.rollback()
    conn.close()


@pytest.fixture
def client_db(db_session):
    def _override():
        yield db_session

    app.dependency_overrides[get_db] = _override
    yield TestClient(app)
    app.dependency_overrides.clear()


@pytest.fixture
def test_roads(db_session):
    """Two roads inside TEST_BBOX and one outside it."""
    def road(name, x0, tier, year, status="deactivated"):
        return RoadSegment(
            external_id=f"T-{name}", road_name=name, source_layer=TEST_LAYER, last_active_year=year,
            status=status, passability_tier=tier, max_slope_pct=12.5, metadata_json={"k": "v"},
            geom=from_shape(MultiLineString([LineString([(x0, 10.2), (x0 + 0.1, 10.3)])]), srid=4326),
        )

    db_session.add_all([
        road("inside-a", -149.8, "hazard", 1980),
        road("inside-b", -149.5, "drivable", 2024, status="active"),
        road("outside", -120.0, "hazard", 1980),
    ])
    db_session.flush()
    return db_session
