"""POST /route: receives start/end points and computes a path-of-least-resistance route."""

import asyncio
import heapq
import json
import math
from typing import Any

import asyncpg
from fastapi import APIRouter, Depends

from ..database import get_pool
from ..schemas import RouteRequest, RouteResponse

router = APIRouter(prefix="/route", tags=["routing"])

# ---------------------------------------------------------------------------
# Resistance tuning ("path of least resistance" weights) for logging routes
# Lower = easier/preferred; higher = more resistance/penalized.
# ---------------------------------------------------------------------------
_STATUS_MULTIPLIERS: dict[str, float] = {
    "expired": 1.35,
    "current": 2.5,
    "pending": 5.0,
    "unknown": 2.0,
}
_MIN_RESISTANCE: float = min(_STATUS_MULTIPLIERS.values())

# Topology & snapping parameters
_NODE_PRECISION: int = 6  # ~0.11m rounding key for shared junctions
_MAX_SNAP_DISTANCE_M: float = 2_500.0

# Area filter. Loading the whole table (every road in BC) on each request was far too
# slow on Vercel serverless, where an in-memory cache rarely survives between calls.
# Instead we only load roads inside a box around start and end, padded so the route
# can wander off the straight line. If no path is found we retry once with a bigger box.
_MAX_STRAIGHT_LINE_M: float = 150_000.0
_PAD_ATTEMPTS: tuple[tuple[float, float], ...] = (
    # (fraction of start-end distance, minimum padding in metres)
    (0.3, 5_000.0),
    (0.8, 15_000.0),
)

_ROUTES_TABLE: str = "public.road_segments"


class _Edge:
    __slots__ = ("to_node", "distance_m", "resistance_cost", "object_id", "status")

    def __init__(
        self,
        to_node: tuple[float, float],
        distance_m: float,
        resistance_cost: float,
        object_id: int,
        status: str,
    ) -> None:
        self.to_node = to_node
        self.distance_m = distance_m
        self.resistance_cost = resistance_cost
        self.object_id = object_id
        self.status = status


@router.post("", response_model=RouteResponse)
async def route(
    body: RouteRequest, pool: asyncpg.Pool = Depends(get_pool)
) -> RouteResponse:
    """Endpoint: extracts start/end coordinates and delegates to find_route()."""
    return await find_route(
        pool=pool,
        start_lat=body.start.lat,
        start_lon=body.start.lon,
        end_lat=body.end.lat,
        end_lon=body.end.lon,
    )


async def find_route(
    pool: asyncpg.Pool,
    start_lat: float,
    start_lon: float,
    end_lat: float,
    end_lon: float,
) -> RouteResponse:
    """Find the lowest-resistance path across database logging routes."""
    if not _is_valid_lat_lon(start_lat, start_lon) or not _is_valid_lat_lon(
        end_lat, end_lon
    ):
        return RouteResponse(
            found=False, message="Invalid start or end latitude/longitude."
        )

    straight_m = _haversine_m(start_lat, start_lon, end_lat, end_lon)
    if straight_m > _MAX_STRAIGHT_LINE_M:
        return RouteResponse(
            found=False,
            message=f"Start and end are too far apart (>{_MAX_STRAIGHT_LINE_M / 1000:.0f} km).",
        )

    last_failure = "No logging route segments near those points."
    for fraction, min_pad_m in _PAD_ATTEMPTS:
        pad_m = max(min_pad_m, straight_m * fraction)
        rows = await _load_route_segments_from_db(
            pool, start_lat, start_lon, end_lat, end_lon, pad_m
        )
        if not rows:
            continue

        # Building the graph and running A* are CPU work; run them off the event loop so
        # other requests (e.g. /segments/search) keep being served meanwhile.
        result = await asyncio.to_thread(
            _route_on_rows, rows, start_lat, start_lon, end_lat, end_lon
        )
        if result.found:
            return result
        last_failure = result.message or last_failure
        # Only a disconnected network is worth retrying with a bigger box; a snap failure
        # (point far from any road) won't be fixed by loading more roads further away.
        if not (result.message or "").startswith("No connected path"):
            return result

    return RouteResponse(found=False, message=last_failure)


def _route_on_rows(
    rows: list[dict[str, Any]],
    start_lat: float,
    start_lon: float,
    end_lat: float,
    end_lon: float,
) -> RouteResponse:
    adjacency = _build_adjacency(rows)
    if not adjacency:
        return RouteResponse(
            found=False, message="No logging route segments available near those points."
        )
    nodes = list(adjacency.keys())

    start_node, start_snap_m = _snap_to_nearest_node(nodes, start_lat, start_lon)
    end_node, end_snap_m = _snap_to_nearest_node(nodes, end_lat, end_lon)

    if start_node is None or start_snap_m > _MAX_SNAP_DISTANCE_M:
        return RouteResponse(
            found=False,
            message=f"Start point is too far from any mapped logging route (>{_MAX_SNAP_DISTANCE_M:.0f}m).",
        )
    if end_node is None or end_snap_m > _MAX_SNAP_DISTANCE_M:
        return RouteResponse(
            found=False,
            message=f"End point is too far from any mapped logging route (>{_MAX_SNAP_DISTANCE_M:.0f}m).",
        )

    if start_node == end_node:
        lon, lat = start_node
        return RouteResponse(
            found=True,
            distance_m=0.0,
            segment_ids=[],
            geometry={"type": "LineString", "coordinates": [[lon, lat], [lon, lat]]},
            message="Start and end snap to the same network node.",
        )

    path_nodes, path_edges, total_distance_m, total_resistance = _astar(
        adjacency, start_node, end_node
    )
    if not path_nodes:
        return RouteResponse(
            found=False,
            message="No connected path found between start and end in the logging route network.",
        )

    # Deduplicate consecutive OBJECTIDs while preserving traversal order
    segment_ids: list[int] = []
    for edge in path_edges:
        if edge.object_id and (not segment_ids or segment_ids[-1] != edge.object_id):
            segment_ids.append(edge.object_id)

    coordinates = [[lon, lat] for lon, lat in path_nodes]
    return RouteResponse(
        found=True,
        distance_m=round(total_distance_m, 2),
        segment_ids=segment_ids,
        geometry={"type": "LineString", "coordinates": coordinates},
        message=(
            f"A* path found (resistance={total_resistance:.1f}, "
            f"snap_start={start_snap_m:.0f}m, snap_end={end_snap_m:.0f}m, "
            f"graph_nodes={len(nodes)})."
        ),
    )


def _build_adjacency(
    rows: list[dict[str, Any]],
) -> dict[tuple[float, float], list[_Edge]]:
    adjacency: dict[tuple[float, float], list[_Edge]] = {}
    for row in rows:
        object_id = int(row["objectid"])
        status = _normalize_status(row.get("life_st_cd"))
        multiplier = _STATUS_MULTIPLIERS.get(status, 2.0)

        for line in _extract_lines_lon_lat(row.get("geojson")):
            for i in range(len(line) - 1):
                lon1, lat1 = line[i]
                lon2, lat2 = line[i + 1]
                n1 = _node_key(lon1, lat1)
                n2 = _node_key(lon2, lat2)
                if n1 == n2:
                    continue

                seg_dist_m = _haversine_m(n1[1], n1[0], n2[1], n2[0])
                if seg_dist_m <= 0:
                    continue

                cost = seg_dist_m * multiplier
                adjacency.setdefault(n1, []).append(
                    _Edge(n2, seg_dist_m, cost, object_id, status)
                )
                adjacency.setdefault(n2, []).append(
                    _Edge(n1, seg_dist_m, cost, object_id, status)
                )
    return adjacency


async def _load_route_segments_from_db(
    pool: asyncpg.Pool,
    start_lat: float,
    start_lon: float,
    end_lat: float,
    end_lon: float,
    pad_m: float,
) -> list[dict[str, Any]]:
    """
    Fetch only the roads inside a padded box around start and end, as WGS84 GeoJSON.
    Uses the same `GEOM && ST_MakeEnvelope(..., 4326)` filter as /segments/search, so the
    GIST index on GEOM does the work instead of a full-table scan.
    """
    mid_lat = (start_lat + end_lat) / 2.0
    pad_lat = pad_m / 111_000.0
    pad_lon = pad_m / (111_000.0 * max(math.cos(math.radians(mid_lat)), 0.01))
    min_lon = max(-180.0, min(start_lon, end_lon) - pad_lon)
    max_lon = min(180.0, max(start_lon, end_lon) + pad_lon)
    min_lat = max(-90.0, min(start_lat, end_lat) - pad_lat)
    max_lat = min(90.0, max(start_lat, end_lat) + pad_lat)

    query = f"""
        SELECT
            "OBJECTID" AS objectid,
            "LIFE_ST_CD" AS life_st_cd,
            ST_AsGeoJSON("GEOM") AS geojson
        FROM {_ROUTES_TABLE}
        WHERE "GEOM" IS NOT NULL
          AND "GEOM" && ST_MakeEnvelope($1::float8, $2::float8, $3::float8, $4::float8, 4326)
    """
    async with pool.acquire() as conn:
        records = await conn.fetch(query, min_lon, min_lat, max_lon, max_lat)
    return [dict(r) for r in records]


def _extract_lines_lon_lat(raw_geojson: Any) -> list[list[tuple[float, float]]]:
    """Extract LineString or MultiLineString coordinate lists as [(lon, lat), ...]."""
    if raw_geojson is None:
        return []

    if isinstance(raw_geojson, str):
        try:
            geom = json.loads(raw_geojson)
        except json.JSONDecodeError:
            return []
    elif isinstance(raw_geojson, dict):
        geom = raw_geojson
    else:
        return []

    geom_type = geom.get("type")
    coords = geom.get("coordinates")
    if not isinstance(coords, list):
        return []

    if geom_type == "LineString":
        line = _clean_line(coords)
        return [line] if len(line) >= 2 else []

    if geom_type == "MultiLineString":
        lines: list[list[tuple[float, float]]] = []
        for part in coords:
            line = _clean_line(part)
            if len(line) >= 2:
                lines.append(line)
        return lines

    return []


def _clean_line(coords: Any) -> list[tuple[float, float]]:
    """Convert raw [lon, lat] pairs into clean float tuples."""
    if not isinstance(coords, list):
        return []
    cleaned: list[tuple[float, float]] = []
    for pt in coords:
        if isinstance(pt, (list, tuple)) and len(pt) >= 2:
            try:
                lon = float(pt[0])
                lat = float(pt[1])
            except (TypeError, ValueError):
                continue
            if _is_valid_lat_lon(lat, lon):
                cleaned.append((lon, lat))
    return cleaned


def _node_key(lon: float, lat: float) -> tuple[float, float]:
    return (round(lon, _NODE_PRECISION), round(lat, _NODE_PRECISION))


def _normalize_status(value: Any) -> str:
    s = str(value or "").strip().lower()
    if s in {"current", "active", "open"}:
        return "current"
    if s in {"pending", "planned", "proposed"}:
        return "pending"
    if s in {"expired", "inactive", "closed", "decommissioned", "retired", "old"}:
        return "expired"
    return s or "unknown"


def _snap_to_nearest_node(
    nodes: list[tuple[float, float]], lat: float, lon: float
) -> tuple[tuple[float, float] | None, float]:
    """Return the closest graph node to (lat, lon) and distance in meters."""
    best_node: tuple[float, float] | None = None
    best_dist = float("inf")
    for node_lon, node_lat in nodes:
        d = _haversine_m(lat, lon, node_lat, node_lon)
        if d < best_dist:
            best_dist = d
            best_node = (node_lon, node_lat)
    return best_node, best_dist


def _astar(
    adjacency: dict[tuple[float, float], list[_Edge]],
    start: tuple[float, float],
    goal: tuple[float, float],
) -> tuple[list[tuple[float, float]], list[_Edge], float, float]:
    """
    A* search minimizing edge resistance_cost.
    Heuristic h(n) = haversine_m(n, goal) * _MIN_RESISTANCE is admissible
    because every edge costs at least distance_m * _MIN_RESISTANCE.
    """
    open_heap: list[tuple[float, float, tuple[float, float]]] = []
    start_h = _haversine_m(start[1], start[0], goal[1], goal[0]) * _MIN_RESISTANCE
    heapq.heappush(open_heap, (start_h, 0.0, start))

    came_from_node: dict[tuple[float, float], tuple[float, float]] = {}
    came_from_edge: dict[tuple[float, float], _Edge] = {}
    g_score: dict[tuple[float, float], float] = {start: 0.0}
    closed: set[tuple[float, float]] = set()

    while open_heap:
        _, current_g, current = heapq.heappop(open_heap)
        if current in closed:
            continue
        if current == goal:
            return _reconstruct_path(
                came_from_node, came_from_edge, start, goal, g_score[goal]
            )

        closed.add(current)

        for edge in adjacency.get(current, ()):
            nxt = edge.to_node
            if nxt in closed:
                continue
            tentative_g = current_g + edge.resistance_cost
            if tentative_g < g_score.get(nxt, float("inf")):
                g_score[nxt] = tentative_g
                came_from_node[nxt] = current
                came_from_edge[nxt] = edge
                h = _haversine_m(nxt[1], nxt[0], goal[1], goal[0]) * _MIN_RESISTANCE
                heapq.heappush(open_heap, (tentative_g + h, tentative_g, nxt))

    return [], [], 0.0, 0.0


def _reconstruct_path(
    came_from_node: dict[tuple[float, float], tuple[float, float]],
    came_from_edge: dict[tuple[float, float], _Edge],
    start: tuple[float, float],
    goal: tuple[float, float],
    total_resistance: float,
) -> tuple[list[tuple[float, float]], list[_Edge], float, float]:
    nodes: list[tuple[float, float]] = [goal]
    edges: list[_Edge] = []
    total_distance_m = 0.0

    curr = goal
    while curr != start:
        prev = came_from_node[curr]
        edge = came_from_edge[curr]
        edges.append(edge)
        total_distance_m += edge.distance_m
        nodes.append(prev)
        curr = prev

    nodes.reverse()
    edges.reverse()
    return nodes, edges, total_distance_m, total_resistance


def _is_valid_lat_lon(lat: float, lon: float) -> bool:
    return (
        math.isfinite(lat)
        and math.isfinite(lon)
        and -90.0 <= lat <= 90.0
        and -180.0 <= lon <= 180.0
    )


def _haversine_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Great-circle distance in metres between two WGS84 points."""
    r = 6_371_000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    h = (
        math.sin((p2 - p1) / 2.0) ** 2
        + math.cos(p1) * math.cos(p2) * math.sin(math.radians(lon2 - lon1) / 2.0) ** 2
    )
    return 2.0 * r * math.asin(min(1.0, math.sqrt(h)))
