"""POST /route: receives the start and end points from the client and calls find_route()."""
import math

import asyncpg
from fastapi import APIRouter, Depends

from ..database import get_pool
from ..schemas import RouteRequest, RouteResponse

router = APIRouter(prefix="/route", tags=["routing"])


# ---------------------------------------------------------------------------
# The endpoint: turns the client's JSON into variables and passes them on.
# ---------------------------------------------------------------------------
@router.post("", response_model=RouteResponse)
async def route(body: RouteRequest, pool: asyncpg.Pool = Depends(get_pool)):
    start = body.start               # LatLon(lat=50.0, lon=-120.5)
    end = body.end

    start_lat = start.lat            # plain floats, ready to use
    start_lon = start.lon
    end_lat, end_lon = end.lat, end.lon

    return await find_route(pool, start_lat, start_lon, end_lat, end_lon)


# ---------------------------------------------------------------------------
# PARTNER: implement the pathfinding in find_route() below.
#
# Inputs : the start and end as plain floats (decimal degrees, WGS84).
#          `pool` is the database connection pool: `async with pool.acquire() as conn:`
#          (remove it from this signature and from the call above if you don't need the database).
# Returns: a RouteResponse. For a path, set found=True, distance_m, segment_ids (OBJECTIDs
#          in order) and geometry (GeoJSON LineString/MultiLineString, coordinates as [lon, lat]).
#          For no path, return RouteResponse(found=False, message="why").
# ---------------------------------------------------------------------------
async def find_route(
    pool: asyncpg.Pool,
    start_lat: float,
    start_lon: float,
    end_lat: float,
    end_lon: float,
) -> RouteResponse:
    # TODO(partner): replace this placeholder (a straight line) with the real algorithm.
    return RouteResponse(
        found=True,
        distance_m=_haversine_m(start_lat, start_lon, end_lat, end_lon),
        segment_ids=[],
        geometry={
            "type": "LineString",
            "coordinates": [[start_lon, start_lat], [end_lon, end_lat]],  # GeoJSON order: [lon, lat]
        },
        message="Placeholder straight line; the real algorithm is not connected yet.",
    )


def _haversine_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Straight-line distance in metres between two points (used by the placeholder)."""
    r = 6_371_000
    p1, p2 = math.radians(lat1), math.radians(lat2)
    h = (
        math.sin((p2 - p1) / 2) ** 2
        + math.cos(p1) * math.cos(p2) * math.sin(math.radians(lon2 - lon1) / 2) ** 2
    )
    return 2 * r * math.asin(math.sqrt(h))
