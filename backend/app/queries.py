"""PostGIS queries that back the road endpoints."""
from __future__ import annotations

import json
from typing import Any

from sqlalchemy import Float, func, literal, literal_column, select
from sqlalchemy.orm import Session

from .models import RoadSegment as R
from .schemas import RoadFilters

# 6 decimal places of lon/lat is ~0.1 m: plenty for roads, and noticeably smaller payloads.
GEOJSON_DECIMALS = 6


def fetch_road_collection(db: Session, f: RoadFilters) -> dict[str, Any]:
    """Return a GeoJSON FeatureCollection (as a dict) for the given bbox + filters."""
    envelope = func.ST_MakeEnvelope(
        literal(f.min_lon, Float),
        literal(f.min_lat, Float),
        literal(f.max_lon, Float),
        literal(f.max_lat, Float),
        literal_column("4326"),
    )

    stmt = (
        select(
            R.id,
            R.external_id,
            R.road_name,
            R.source_layer,
            R.last_active_year,
            R.status,
            R.passability_tier,
            R.max_slope_pct,
            R.metadata_json,
            func.ST_AsGeoJSON(R.geom, GEOJSON_DECIMALS).label("geometry"),
        )
        # `geom && envelope AND _ST_Intersects(...)` -> planner uses the GIST index.
        .where(func.ST_Intersects(R.geom, envelope))
        .order_by(R.id)
        .limit(f.limit + 1)  # one extra row tells us whether the result was truncated
    )
    if f.min_year is not None:
        stmt = stmt.where(R.last_active_year >= f.min_year)
    if f.max_year is not None:
        stmt = stmt.where(R.last_active_year <= f.max_year)
    if f.passability_tier:
        stmt = stmt.where(R.passability_tier.in_(f.passability_tier))
    if f.source_layer:
        stmt = stmt.where(R.source_layer.in_(f.source_layer))

    rows = db.execute(stmt).all()
    truncated = len(rows) > f.limit

    features = [
        {
            "type": "Feature",
            "id": row.id,
            "geometry": json.loads(row.geometry),
            "properties": {
                "external_id": row.external_id,
                "road_name": row.road_name,
                "source_layer": row.source_layer,
                "last_active_year": row.last_active_year,
                "status": row.status,
                "passability_tier": row.passability_tier,
                "max_slope_pct": row.max_slope_pct,
                "metadata_json": row.metadata_json,
            },
        }
        for row in rows[: f.limit]
    ]
    return {"type": "FeatureCollection", "features": features, "truncated": truncated}
