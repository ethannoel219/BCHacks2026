from __future__ import annotations

import json

import pytest
from sqlalchemy.exc import OperationalError

from BCHacks2026.backend.app.database import get_db
from BCHacks2026.backend.app.main2 import app

from .conftest import TEST_BBOX, TEST_LAYER

PROPERTY_KEYS = {
    "external_id", "road_name", "source_layer", "last_active_year",
    "status", "passability_tier", "max_slope_pct", "metadata_json",
}


# ------------------------------------------------------------------ /health
def test_health_ok(client_db):
    r = client_db.get("/health")
    assert r.status_code == 200
    assert r.json() == {"status": "ok", "postgis": True}


def test_health_reports_503_when_db_is_down(client_nodb):
    class Broken:
        def execute(self, *a, **k):
            raise OperationalError("SELECT 1", {}, Exception("connection refused"))

        def close(self):
            pass

    def _override():
        yield Broken()

    app.dependency_overrides[get_db] = _override
    r = client_nodb.get("/health")
    assert r.status_code == 503
    assert r.json() == {"status": "error", "postgis": False}


# ------------------------------------------------------------------ bbox / filter validation
@pytest.mark.parametrize(
    "params",
    [
        {"min_lon": -119, "min_lat": 49, "max_lon": -120, "max_lat": 50},    # inverted lon
        {"min_lon": -120, "min_lat": 50, "max_lon": -119, "max_lat": 49},    # inverted lat
        {"min_lon": -120, "min_lat": 49, "max_lon": -120, "max_lat": 50},    # zero-width lon
        {"min_lon": -120, "min_lat": 49, "max_lon": -119, "max_lat": 49},    # zero-height lat
        {"min_lon": -181, "min_lat": 49, "max_lon": -119, "max_lat": 50},    # lon out of range
        {"min_lon": -120, "min_lat": 49, "max_lon": 181, "max_lat": 50},
        {"min_lon": -120, "min_lat": -91, "max_lon": -119, "max_lat": 50},   # lat out of range
        {"min_lon": -120, "min_lat": 49, "max_lon": -119, "max_lat": 91},
        {"min_lon": -120, "min_lat": 49, "max_lon": -119},                    # missing param
        {"min_lon": "abc", "min_lat": 49, "max_lon": -119, "max_lat": 50},   # not a number
    ],
)
def test_roads_rejects_bad_bbox(client_nodb, params):
    assert client_nodb.get("/roads", params=params).status_code == 422
    assert client_nodb.get("/roads/export", params=params).status_code == 422


@pytest.mark.parametrize(
    "extra",
    [
        {"limit": 0}, {"limit": 10001}, {"min_year": 2000, "max_year": 1990},
        {"passability_tier": "bogus"}, {"passability_tier": "hazard,bogus"},
    ],
)
def test_roads_rejects_bad_filters(client_nodb, extra):
    r = client_nodb.get("/roads", params={**TEST_BBOX, **extra})
    assert r.status_code == 422


# ------------------------------------------------------------------ GeoJSON output
def test_roads_returns_feature_collection(client_db, test_roads):
    r = client_db.get("/roads", params={**TEST_BBOX, "source_layer": TEST_LAYER})
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("application/geo+json")
    body = r.json()
    assert body["type"] == "FeatureCollection"
    assert body["truncated"] is False
    assert len(body["features"]) == 2  # the "outside" road is excluded by the bbox

    for f in body["features"]:
        assert f["type"] == "Feature"
        assert isinstance(f["id"], int)
        assert f["geometry"]["type"] == "MultiLineString"
        assert all(len(pt) == 2 for line in f["geometry"]["coordinates"] for pt in line)
        assert set(f["properties"]) == PROPERTY_KEYS
        assert f["properties"]["source_layer"] == TEST_LAYER
        assert f["properties"]["metadata_json"] == {"k": "v"}


def test_empty_result_is_still_valid_geojson(client_db, test_roads):
    r = client_db.get("/roads", params={**TEST_BBOX, "source_layer": "does_not_exist"})
    assert r.json() == {"type": "FeatureCollection", "features": [], "truncated": False}


def test_filters(client_db, test_roads):
    base = {**TEST_BBOX, "source_layer": TEST_LAYER}
    names = lambda **kw: sorted(  # noqa: E731
        f["properties"]["road_name"] for f in client_db.get("/roads", params={**base, **kw}).json()["features"]
    )
    assert names(passability_tier="hazard") == ["inside-a"]
    assert names(passability_tier="hazard,drivable") == ["inside-a", "inside-b"]
    assert names(passability_tier=["hazard", "drivable"]) == ["inside-a", "inside-b"]
    assert names(min_year=2000) == ["inside-b"]
    assert names(max_year=2000) == ["inside-a"]
    assert names(min_year=1990, max_year=2010) == []


def test_limit_marks_truncated(client_db, test_roads):
    body = client_db.get("/roads", params={**TEST_BBOX, "source_layer": TEST_LAYER, "limit": 1}).json()
    assert len(body["features"]) == 1
    assert body["truncated"] is True


def test_export_is_a_download(client_db, test_roads):
    r = client_db.get("/roads/export", params={**TEST_BBOX, "source_layer": TEST_LAYER})
    assert r.status_code == 200
    assert r.headers["content-disposition"] == 'attachment; filename="second-life-roads.geojson"'
    body = json.loads(r.content)
    assert body["type"] == "FeatureCollection" and len(body["features"]) == 2


# ------------------------------------------------------------------ CORS
@pytest.mark.parametrize(
    "origin,allowed",
    [
        ("http://localhost:5173", True),
        ("https://second-life-git-feat-x-team.vercel.app", True),
        ("https://evil.example.com", False),
        ("https://vercel.app.evil.com", False),
    ],
)
def test_cors(client_nodb, origin, allowed):
    r = client_nodb.options(
        "/roads", headers={"Origin": origin, "Access-Control-Request-Method": "GET"}
    )
    assert ("access-control-allow-origin" in r.headers) is allowed
