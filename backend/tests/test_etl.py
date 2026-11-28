"""Unit tests for the ETL normalisation + readers (no database needed)."""
from __future__ import annotations

import geopandas as gpd
import pandas as pd
import pytest
from pyproj import Transformer
from shapely.geometry import LineString, MultiLineString, Point, Polygon

from backend.app.models import PASSABILITY_TIERS
from backend.etl.load_roads import read_source
from backend.etl.normalize import (
    build_records, map_columns, normalize_status, normalize_tier,
    prepare_geometries, to_multilinestring, to_year,
)
from backend.etl.sample_data import generate_sample_features


def test_linestring_becomes_multilinestring():
    mls = to_multilinestring(LineString([(0, 0), (1, 1)]))
    assert isinstance(mls, MultiLineString) and len(mls.geoms) == 1
    assert to_multilinestring(Point(0, 0)) is None
    assert to_multilinestring(Polygon([(0, 0), (1, 0), (1, 1)])) is None


def test_bc_albers_is_reprojected_and_z_dropped():
    to_albers = Transformer.from_crs("EPSG:4326", "EPSG:3005", always_xy=True)
    pts = [to_albers.transform(-119.5, 49.9), to_albers.transform(-119.4, 49.95)]
    gdf = gpd.GeoDataFrame({"a": [1]}, geometry=[LineString([(x, y, 800.0) for x, y in pts])], crs="EPSG:3005")
    out = prepare_geometries(gdf)
    coords = list(out.geometry.iloc[0].geoms[0].coords)
    assert out.crs.to_epsg() == 4326
    assert coords[0] == pytest.approx((-119.5, 49.9), abs=1e-6)  # lon, lat order and no Z
    assert len(coords[0]) == 2


def test_flexible_column_mapping_and_metadata_passthrough():
    gdf = gpd.GeoDataFrame(
        {
            "TENURE_ID": [1234.0], "Name": ["Old Spur"], "LAST YEAR": ["1987-06-01"],
            "Slope": ["14.5%"], "ROAD_STATUS": ["Decommissioned"], "Access Class": ["4x4"],
            "surveyor": ["J. Smith"], "notes": [None],
        },
        geometry=[LineString([(-119.5, 49.9), (-119.4, 49.95)])], crs="EPSG:4326",
    )
    (rec,) = build_records(prepare_geometries(gdf), default_source_layer="gpkg_import")
    assert rec["external_id"] == "1234"
    assert rec["road_name"] == "Old Spur"
    assert rec["last_active_year"] == 1987
    assert rec["max_slope_pct"] == 14.5
    assert rec["status"] == "deactivated"
    assert rec["passability_tier"] == "drivable"
    assert rec["source_layer"] == "gpkg_import"
    assert rec["metadata_json"] == {"surveyor": "J. Smith"}  # unmapped kept; mapped & null dropped
    assert rec["geom"].geom_type == "MultiLineString"


def test_unrecognised_tier_is_kept_in_metadata():
    gdf = gpd.GeoDataFrame({"passability": ["swampy"]}, geometry=[LineString([(0, 0), (1, 1)])], crs=4326)
    (rec,) = build_records(prepare_geometries(gdf))
    assert rec["passability_tier"] == "unknown"
    assert rec["metadata_json"] == {"raw_passability_tier": "swampy"}


def test_source_layer_override_and_default_tier():
    gdf = gpd.GeoDataFrame({"source": ["x"]}, geometry=[LineString([(0, 0), (1, 1)])], crs=4326)
    assert build_records(gdf, source_layer="cli")[0]["source_layer"] == "cli"
    assert build_records(gdf)[0]["source_layer"] == "x"
    assert build_records(gdf, default_tier="atv_foot")[0]["passability_tier"] == "atv_foot"


def test_value_helpers():
    assert to_year("Aug 1987") == 1987 and to_year(2009.0) == 2009 and to_year("n/a") is None
    assert to_year(12) is None
    assert normalize_tier("ATV/Foot")[0] == "atv_foot"
    assert normalize_status("Brushed In") == "overgrown"
    assert map_columns(["id", "OBJECTID", "x"]) == {"external_id": "OBJECTID"}  # priority order, one use each


def test_csv_with_wkt(tmp_path):
    p = tmp_path / "roads.csv"
    pd.DataFrame(
        {
            "road_id": ["0042", "b", "c"],
            "wkt": ["LINESTRING (-119.5 49.9, -119.4 49.95)", "SRID=4326;LINESTRING (-119.3 49.8, -119.2 49.9)", "POINT (0 0)"],
            "year": [1990, 2001, 2010],
        }
    ).to_csv(p, index=False)
    gdf = prepare_geometries(read_source(p))
    recs = build_records(gdf, default_source_layer="csv_import")
    assert [r["external_id"] for r in recs] == ["0042", "b"]  # leading zero kept; POINT row dropped
    assert all(r["geom"].geom_type == "MultiLineString" for r in recs)


def test_sample_data_shape():
    feats = generate_sample_features()
    assert len(feats) == 25
    assert {f["properties"]["passability_tier"] for f in feats} <= set(PASSABILITY_TIERS)
    assert {f["properties"]["source_layer"] for f in feats} == {"historical_logging", "kml_import", "current_osm"}
    for f in feats:
        assert f["geometry"]["type"] == "MultiLineString"
        assert f["properties"]["metadata_json"]["sample"] is True
        for line in f["geometry"]["coordinates"]:
            for lon, lat in line:
                assert -119.8 < lon < -119.0 and 49.6 < lat < 50.2
    assert generate_sample_features() == feats  # deterministic


def test_kml_style_noise_is_not_kept_in_metadata():
    gdf = gpd.GeoDataFrame(
        {"Name": ["x"], "extrude": [0], "tessellate": [-1], "visibility": [-1], "description": ["d"]},
        geometry=[LineString([(0, 0), (1, 1)])], crs=4326,
    )
    assert build_records(gdf)[0]["metadata_json"] == {"description": "d"}
