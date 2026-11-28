"""Turn arbitrary road datasets (provincial layers, KML, CSV...) into canonical `roads` rows.

Pure functions only (no database access) so they are easy to unit-test.
"""
from __future__ import annotations

import json
import math
import re
from datetime import date, datetime
from typing import Any

import geopandas as gpd
import numpy as np
import pandas as pd
from shapely.geometry import LineString, MultiLineString
from shapely.geometry.base import BaseGeometry

from ..app.models import PASSABILITY_TIERS

TARGET_CRS = "EPSG:4326"

# Canonical field -> accepted source column names, in priority order.
# Names are compared after lower-casing and stripping every non-alphanumeric character,
# so "TENURE_ID", "Tenure ID" and "tenure-id" all match "tenureid".
COLUMN_ALIASES: dict[str, tuple[str, ...]] = {
    "external_id": (
        "externalid", "tenureid", "roadid", "roadsectionid", "forestfileid",
        "featureid", "objectid", "fid", "id",
    ),
    "road_name": ("roadname", "name", "rdname", "roadlabel", "label", "title", "road"),
    "source_layer": ("sourcelayer", "source", "layer", "dataset"),
    "last_active_year": (
        "lastactiveyear", "lastyear", "lastuseyear", "lastused", "lastactive",
        "deactivationyear", "deactivatedyear", "closedyear", "harvestyear", "year", "yr",
    ),
    "status": ("status", "roadstatus", "condition", "lifecyclestatus"),
    "passability_tier": ("passabilitytier", "passability", "tier", "accessclass", "drivability"),
    "max_slope_pct": ("maxslopepct", "maxslope", "slopepct", "slope", "gradepct", "grade"),
    "metadata_json": ("metadatajson", "metadata"),
}

TIER_SYNONYMS: dict[str, str] = {
    **{t: t for t in PASSABILITY_TIERS},
    "drive": "drivable", "road": "drivable", "truck": "drivable", "2wd": "drivable", "4x4": "drivable",
    "atv": "atv_foot", "foot": "atv_foot", "trail": "atv_foot", "walkable": "atv_foot", "atv_trail": "atv_foot",
    "overgrown": "overgrown_firebreak", "firebreak": "overgrown_firebreak",
    "hazardous": "hazard", "unsafe": "hazard", "impassable": "hazard", "washout": "hazard",
}

STATUS_SYNONYMS: dict[str, str] = {
    "active": "active", "open": "active", "in_use": "active", "current": "active",
    "deactivated": "deactivated", "closed": "deactivated", "decommissioned": "deactivated",
    "inactive": "deactivated", "abandoned": "deactivated", "retired": "deactivated",
    "overgrown": "overgrown", "brushed_in": "overgrown", "reclaimed": "overgrown",
    "unknown": "unknown",
}

# Presentation-only attributes GDAL adds to every KML placemark; not worth keeping.
NOISE_COLUMNS = {"extrude", "tessellate", "visibility", "altitudemode", "draworder"}

_YEAR_RE = re.compile(r"(?<!\d)(1[89]\d{2}|20\d{2})(?!\d)")


# --------------------------------------------------------------------------- value helpers
def _is_missing(v: Any) -> bool:
    if v is None:
        return True
    if isinstance(v, float) and math.isnan(v):
        return True
    try:
        return bool(pd.isna(v)) if not isinstance(v, (list, dict, tuple, np.ndarray)) else False
    except (TypeError, ValueError):
        return False


def json_safe(v: Any) -> Any:
    """Convert numpy/pandas/datetime values into plain JSON-serialisable Python."""
    if _is_missing(v):
        return None
    if isinstance(v, np.generic):
        return json_safe(v.item())
    if isinstance(v, (pd.Timestamp, datetime, date)):
        return v.isoformat()
    if isinstance(v, bytes):
        return v.decode("utf-8", errors="replace")
    if isinstance(v, dict):
        return {str(k): json_safe(x) for k, x in v.items()}
    if isinstance(v, (list, tuple, np.ndarray)):
        return [json_safe(x) for x in v]
    if isinstance(v, float) and math.isinf(v):
        return None
    if isinstance(v, (str, int, float, bool)):
        return v
    return str(v)


def _clean_text(v: Any) -> str | None:
    v = json_safe(v)
    if v is None:
        return None
    if isinstance(v, float) and v.is_integer():
        v = int(v)  # CSV/DBF ints that pandas upcast to float: "123.0" -> "123"
    s = str(v).strip()
    return s or None


def _slug(v: Any) -> str | None:
    s = _clean_text(v)
    return re.sub(r"[^a-z0-9]+", "_", s.lower()).strip("_") if s else None


def to_year(v: Any) -> int | None:
    v = json_safe(v)
    if v is None:
        return None
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        y = int(v)
        return y if 1800 <= y <= 2100 else None
    m = _YEAR_RE.search(str(v))  # "2009-06-01", "Aug 1987", "1987"
    return int(m.group(1)) if m else None


def to_float(v: Any) -> float | None:
    v = json_safe(v)
    if v is None:
        return None
    try:
        f = float(str(v).replace("%", "").strip()) if not isinstance(v, (int, float)) else float(v)
    except ValueError:
        return None
    return f if math.isfinite(f) else None


def normalize_tier(v: Any) -> tuple[str, str | None]:
    """Return (canonical tier, raw value if it was not recognised)."""
    slug = _slug(v)
    if slug is None:
        return "unknown", None
    if slug in TIER_SYNONYMS:
        return TIER_SYNONYMS[slug], None
    return "unknown", _clean_text(v)


def normalize_status(v: Any) -> str | None:
    slug = _slug(v)
    if slug is None:
        return None
    return STATUS_SYNONYMS.get(slug, slug)


def _as_dict(v: Any) -> dict[str, Any]:
    """Existing metadata blob (dict, or JSON text such as GDAL gives for nested GeoJSON)."""
    if isinstance(v, str):
        try:
            v = json.loads(v)
        except ValueError:
            return {}
    return json_safe(v) if isinstance(v, dict) else {}


# --------------------------------------------------------------------------- geometry
def to_multilinestring(geom: BaseGeometry | None) -> MultiLineString | None:
    """LineString -> MultiLineString. Collections keep only their line parts. Anything else -> None."""
    if geom is None or geom.is_empty:
        return None
    if isinstance(geom, MultiLineString):
        return geom
    if isinstance(geom, LineString):
        return MultiLineString([geom])
    if hasattr(geom, "geoms"):  # GeometryCollection (or odd multi-types)
        lines: list[LineString] = []
        for part in geom.geoms:
            mls = to_multilinestring(part)
            if mls is not None:
                lines.extend(mls.geoms)
        return MultiLineString(lines) if lines else None
    return None  # Point / Polygon: not a road


def prepare_geometries(gdf: gpd.GeoDataFrame, assume_crs: str | None = None) -> gpd.GeoDataFrame:
    """Reproject to EPSG:4326, drop Z, drop non-line / empty / out-of-range geometries."""
    if gdf.crs is None:
        gdf = gdf.set_crs(assume_crs or TARGET_CRS)
    elif assume_crs and gdf.crs.to_epsg() is None:
        gdf = gdf.set_crs(assume_crs, allow_override=True)
    gdf = gdf.to_crs(TARGET_CRS)  # always lon/lat order (BC Albers EPSG:3005 etc. handled here)
    gdf = gdf.set_geometry(gdf.geometry.force_2d())
    gdf = gdf.set_geometry(gdf.geometry.map(to_multilinestring))
    gdf = gdf[gdf.geometry.notna()]
    minx, miny, maxx, maxy = (gdf.geometry.bounds[c] for c in ("minx", "miny", "maxx", "maxy"))
    ok = (minx >= -180) & (maxx <= 180) & (miny >= -90) & (maxy <= 90)
    return gdf[ok].copy()


# --------------------------------------------------------------------------- column mapping
def map_columns(columns: list[str], geometry_column: str | None = None) -> dict[str, str]:
    """Return {canonical_field: source_column}. Each source column is used at most once."""
    lookup: dict[str, str] = {}
    for col in columns:
        if col == geometry_column:
            continue
        lookup.setdefault(re.sub(r"[^a-z0-9]", "", str(col).lower()), col)

    mapping: dict[str, str] = {}
    used: set[str] = set()
    for field, aliases in COLUMN_ALIASES.items():
        for alias in aliases:
            col = lookup.get(alias)
            if col is not None and col not in used:
                mapping[field] = col
                used.add(col)
                break
    return mapping


def build_records(
    gdf: gpd.GeoDataFrame,
    *,
    source_layer: str | None = None,
    default_source_layer: str = "imported",
    default_tier: str | None = None,
) -> list[dict[str, Any]]:
    """Convert a prepared (EPSG:4326, MultiLineString) GeoDataFrame into `roads` row dicts.

    `source_layer` (CLI flag) overrides any mapped column; otherwise the mapped column is used,
    falling back to `default_source_layer`.
    """
    geom_col = gdf.geometry.name
    mapping = map_columns(list(gdf.columns), geom_col)
    mapped_cols = set(mapping.values())
    attrs = gdf.drop(columns=[geom_col]).to_dict("records")

    records: list[dict[str, Any]] = []
    for row, geom in zip(attrs, gdf.geometry, strict=True):
        meta: dict[str, Any] = {}
        if "metadata_json" in mapping:
            meta.update(_as_dict(row.get(mapping["metadata_json"])))
        for col, val in row.items():
            if col in mapped_cols or str(col).lower() in NOISE_COLUMNS:
                continue
            val = json_safe(val)
            if val is not None:
                meta[str(col)] = val

        def get(field: str) -> Any:
            return row.get(mapping[field]) if field in mapping else None

        tier, raw_tier = normalize_tier(get("passability_tier"))
        if "passability_tier" not in mapping and default_tier:
            tier = default_tier
        if raw_tier:
            meta["raw_passability_tier"] = raw_tier

        records.append(
            {
                "external_id": _clean_text(get("external_id")),
                "road_name": _clean_text(get("road_name")),
                "source_layer": source_layer or _clean_text(get("source_layer")) or default_source_layer,
                "last_active_year": to_year(get("last_active_year")),
                "status": normalize_status(get("status")),
                "passability_tier": tier,
                "max_slope_pct": to_float(get("max_slope_pct")),
                "metadata_json": meta or None,
                "geom": geom,  # shapely MultiLineString, EPSG:4326
            }
        )
    return records
