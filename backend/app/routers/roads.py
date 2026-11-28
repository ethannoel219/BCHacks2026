from __future__ import annotations

import json

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import JSONResponse, Response
from sqlalchemy.orm import Session

from ..db import get_db
from ..models import PASSABILITY_TIERS
from ..queries import fetch_road_collection
from ..schemas import RoadFeatureCollection, RoadFilters

router = APIRouter(prefix="/roads", tags=["roads"])

GEOJSON_MEDIA_TYPE = "application/geo+json"
EXPORT_FILENAME = "second-life-roads.geojson"


def _split_csv(values: list[str] | None) -> tuple[str, ...]:
    """Accept both `?x=a&x=b` and `?x=a,b` (and mixes), de-duplicated, order preserved."""
    out: list[str] = []
    for raw in values or []:
        for part in raw.split(","):
            part = part.strip()
            if part and part not in out:
                out.append(part)
    return tuple(out)


def road_filters(
    min_lon: float = Query(..., ge=-180, le=180, description="West edge of the bounding box"),
    min_lat: float = Query(..., ge=-90, le=90, description="South edge of the bounding box"),
    max_lon: float = Query(..., ge=-180, le=180, description="East edge of the bounding box"),
    max_lat: float = Query(..., ge=-90, le=90, description="North edge of the bounding box"),
    min_year: int | None = Query(None, ge=1800, le=2100, description="last_active_year >= this"),
    max_year: int | None = Query(None, ge=1800, le=2100, description="last_active_year <= this"),
    passability_tier: list[str] | None = Query(
        None, description=f"Repeat or comma-separate. One of: {', '.join(PASSABILITY_TIERS)}"
    ),
    source_layer: list[str] | None = Query(None, description="Repeat or comma-separate"),
    limit: int = Query(2000, ge=1, le=10000, description="Max features returned"),
) -> RoadFilters:
    if min_lon >= max_lon:
        raise HTTPException(422, "min_lon must be less than max_lon")
    if min_lat >= max_lat:
        raise HTTPException(422, "min_lat must be less than max_lat")
    if min_year is not None and max_year is not None and min_year > max_year:
        raise HTTPException(422, "min_year must be less than or equal to max_year")

    tiers = tuple(t.lower() for t in _split_csv(passability_tier))
    bad = [t for t in tiers if t not in PASSABILITY_TIERS]
    if bad:
        raise HTTPException(
            422,
            f"Unknown passability_tier {bad}. Allowed: {', '.join(PASSABILITY_TIERS)}",
        )

    return RoadFilters(
        min_lon=min_lon,
        min_lat=min_lat,
        max_lon=max_lon,
        max_lat=max_lat,
        min_year=min_year,
        max_year=max_year,
        passability_tier=tiers,
        source_layer=_split_csv(source_layer),
        limit=limit,
    )


@router.get(
    "",
    # Documented via `responses` rather than `response_model` so FastAPI doesn't re-validate
    # up to 10k features on every request.
    responses={200: {"model": RoadFeatureCollection, "content": {GEOJSON_MEDIA_TYPE: {}}}},
    summary="Roads intersecting a bounding box, as GeoJSON",
)
def list_roads(filters: RoadFilters = Depends(road_filters), db: Session = Depends(get_db)):
    return JSONResponse(fetch_road_collection(db, filters), media_type=GEOJSON_MEDIA_TYPE)


@router.get(
    "/export",
    responses={200: {"model": RoadFeatureCollection, "content": {GEOJSON_MEDIA_TYPE: {}}}},
    summary="Same as /roads, as a downloadable .geojson file for offline field use",
)
def export_roads(filters: RoadFilters = Depends(road_filters), db: Session = Depends(get_db)):
    body = json.dumps(fetch_road_collection(db, filters), separators=(",", ":"))
    return Response(
        content=body,
        media_type=GEOJSON_MEDIA_TYPE,
        headers={"Content-Disposition": f'attachment; filename="{EXPORT_FILENAME}"'},
    )
