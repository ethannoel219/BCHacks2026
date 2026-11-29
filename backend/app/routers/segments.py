"""POST /segments/search: look up road segments from a JSON request body."""
import asyncio
import json
import logging
import math
from typing import Any

import asyncpg
from fastapi import APIRouter, Depends, HTTPException

from .. import config
from ..database import get_pool
from ..quality import blend_with_reviews, score_road
from ..schemas import SegmentSearch

logger = logging.getLogger("road_api")
router = APIRouter(prefix="/segments", tags=["segments"])

# Column names in ONE place. Names with capitals must be double-quoted exactly as they
# appear in the table; all-lowercase names need no quotes.
ID = '"OBJECTID"'
GEOM = '"GEOM"'

# Columns returned for every result. Adjust to match your table.
BASE_COLUMNS = f"""
    {ID} AS "OBJECTID",
    "FFID",
    "RD_SECT_ID",
    "RD_SCT_LEN",
    "RD_SECT_NM",
    "LIFE_ST_CD",
    "FIL_TP_DSC",
    "CLIENT_NM",
    "LOCATION",
    "GEO_DST_NM",
    "FTRLNGTH",
    "AWARD_DATE",
    "EXPIRY_DT",
    "RETIRE_DT"
"""


@router.post("/search")
async def search_segments(
    body: SegmentSearch,
    pool: asyncpg.Pool = Depends(get_pool),
) -> dict[str, Any]:
    args: list[Any] = []

    def p(value: Any) -> str:
        """Register a query parameter and return its $n placeholder (values are never inlined)."""
        args.append(value)
        return f"${len(args)}"

    where: list[str] = []
    select_extra = ""
    order_by = ID

    if body.object_ids:
        where.append(f"{ID} = ANY({p(body.object_ids)}::bigint[])")

    if body.bbox:
        b = body.bbox
        where.append(
            f"{GEOM} && ST_MakeEnvelope("
            f"{p(b.min_lon)}::float8, {p(b.min_lat)}::float8, "
            f"{p(b.max_lon)}::float8, {p(b.max_lat)}::float8, 4326)"
        )

    if body.near:
        n = body.near
        point = f"ST_SetSRID(ST_MakePoint({p(n.lon)}::float8, {p(n.lat)}::float8), 4326)::geography"
        # Box pre-filter in degrees so the GIST index on GEOM is used; the ::geography
        # ST_DWithin below can't use it and scans every row on its own (~25 s vs <1 s).
        # 1 degree of longitude shrinks with latitude, so divide by cos(lat) (generous box).
        deg = n.radius_m / 111_000 / max(math.cos(math.radians(n.lat)), 0.01)
        where.append(f"{GEOM} && ST_Expand(({point})::geometry, {p(deg)}::float8)")
        where.append(f"ST_DWithin({GEOM}::geography, {point}, {p(n.radius_m)}::float8)")
        select_extra += f", ST_Distance({GEOM}::geography, {point}) AS distance_m"
        order_by = f"distance_m, {ID}"

    if body.include_geometry:
        select_extra += f", ST_AsGeoJSON({GEOM}) AS geometry"

    where_sql = ("WHERE " + " AND ".join(where)) if where else ""
    sql = f"""
        SELECT {BASE_COLUMNS}{select_extra}, COUNT(*) OVER() AS total_count
        FROM public.road_segments
        {where_sql}
        ORDER BY {order_by}
        LIMIT {p(body.limit)} OFFSET {p(body.offset)}
    """

    try:
        async with pool.acquire() as conn:
            rows = await conn.fetch(sql, *args)
    except asyncpg.PostgresError as exc:
        logger.exception("Query failed")
        detail = f"{type(exc).__name__}: {exc}" if config.API_DEBUG else "Database query failed"
        raise HTTPException(status_code=500, detail=detail) from exc
    except (OSError, asyncpg.InterfaceError, asyncio.TimeoutError) as exc:
        logger.exception("Database unreachable")
        raise HTTPException(status_code=503, detail="Database unavailable") from exc

    # One query for all visible reviews, so the grade can blend them in.
    # Confirmed reviews count double. Hidden (flagged) reviews are ignored.
    review_stats: dict[int, tuple[float, int]] = {}
    if rows:
        try:
            async with pool.acquire() as conn:
                agg = await conn.fetch(
                    """
                    SELECT object_id,
                           COUNT(*) AS n,
                           SUM(rating * (1 + LEAST(confirm_count, 2)))::float
                               / SUM(1 + LEAST(confirm_count, 2)) AS weighted_avg
                    FROM public.road_reviews
                    WHERE object_id = ANY($1::bigint[]) AND NOT hidden
                    GROUP BY object_id
                    """,
                    [int(r["OBJECTID"]) for r in rows],
                )
            review_stats = {
                int(r["object_id"]): (float(r["weighted_avg"]), int(r["n"])) for r in agg
            }
        except Exception:
            logger.exception("Review aggregate failed; using permit grades only")
            review_stats = {}

    results = []
    for row in rows:
        item = {k: v for k, v in dict(row).items() if k not in ("total_count", "geometry")}
        if body.include_geometry:
            item["geometry"] = json.loads(row["geometry"]) if row["geometry"] else None
        permit = score_road(item)
        avg, n = review_stats.get(int(row["OBJECTID"]), (None, 0))
        item["quality"] = blend_with_reviews(permit, avg, n) if n else permit
        results.append(item)

    return {
        "total": rows[0]["total_count"] if rows else 0,
        "count": len(results),
        "limit": body.limit,
        "offset": body.offset,
        "results": results,
    }
