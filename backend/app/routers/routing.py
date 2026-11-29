"""POST /route: receives start/end points and computes a path-of-least-resistance route.

Same endpoint, same response shape, same resistance weights and A*, same area-filtered loading
(only roads near the start/end are fetched). Three problems from the previous version are fixed:

  1. SMALL GAPS. Roads that look joined but stop a few metres short of each other were separate
     islands, so no route existed. A road end that stops within the gap tolerance of another road is
     now linked to it (to a vertex, or to the middle of a line, which is split there). A strict
     tolerance is tried first and a looser one only if no route exists (_GAP_TOLERANCE_TIERS_M).
  2. CLICKS NEAR BUT NOT ON A ROAD. The old code snapped to the single nearest vertex, which was
     often on an isolated stub. Now each click is attached to the road at the exact nearest point
     of each of the few closest *separate* road networks (only ones about as close as the nearest,
     see _CANDIDATE_SLACK_M), and A* picks whichever one connects. A click can never hop far across
     open ground to reach a different road.
  3. OUTPUT LINE. The route starts and ends at the exact snapped points on the road (partial first
     and last segments are trimmed), and the stored line shape is followed all the way. Draw
     `geometry`; `segment_ids` only lists which roads were touched and includes partially used ones.
"""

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

Node = tuple[float, float]  # (lon, lat), rounded so shared junctions get the same key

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

# Gap / snapping tuning
# Gap tolerances (metres) tried in order: a road end this close to another road counts as connected.
# The strict one runs first so dead ends beside parallel roads aren't joined by accident; the looser
# one only runs when the strict network has no route.
_GAP_TOLERANCE_TIERS_M: tuple[float, ...] = (15.0, 60.0)
# A click attaches to a separate road network only if it is within this much of the closest road.
_CANDIDATE_SLACK_M: float = 60.0
_GAP_MULTIPLIER: float = 3.0  # crossing a gap costs this x its length (real junctions are preferred)
_CONNECTOR_MULTIPLIER: float = 3.0  # cost of the short hop from a click to the road
_MAX_CANDIDATE_COMPONENTS: int = 4  # per click, how many separate road networks to try attaching to
_MAX_SNAP_DISTANCE_M: float = 2_500.0
_MAX_EDGE_M: float = 400.0  # long straight pieces are subdivided so snapping stays precise
_VERTEX_SNAP_M: float = 0.5  # a projection this close to a vertex just uses the vertex
_GRID_CELL_M: float = 60.0  # spatial index cell size

# Topology
_NODE_PRECISION: int = 6  # ~0.11m rounding key for shared junctions

# A* heuristic uses the cheapest cost-per-metre of any edge type, so it stays admissible.
_MIN_RESISTANCE: float = min(
    min(_STATUS_MULTIPLIERS.values()), _GAP_MULTIPLIER, _CONNECTOR_MULTIPLIER
)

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
        to_node: Node,
        distance_m: float,
        resistance_cost: float,
        object_id: int,
        status: str,
    ) -> None:
        self.to_node = to_node
        self.distance_m = distance_m
        self.resistance_cost = resistance_cost
        self.object_id = object_id  # 0 for gap links and click connectors
        self.status = status  # "gap" and "connector" mark the synthetic links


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
        for gap_tolerance_m in _GAP_TOLERANCE_TIERS_M:
            result = await asyncio.to_thread(
                _route_on_rows, rows, start_lat, start_lon, end_lat, end_lon, gap_tolerance_m
            )
            if result.found:
                return result
            last_failure = result.message or last_failure
            # A snap failure (point far from any road) can't be fixed by a looser gap tolerance
            # or a bigger box, so report it right away.
            if not (result.message or "").startswith("No connected path"):
                return result
        # Still disconnected: try again with a bigger box (next pad attempt).

    return RouteResponse(found=False, message=last_failure)


def _route_on_rows(
    rows: list[dict[str, Any]],
    start_lat: float,
    start_lon: float,
    end_lat: float,
    end_lon: float,
    gap_tolerance_m: float = _GAP_TOLERANCE_TIERS_M[0],
) -> RouteResponse:
    net, dangling = _build_network(
        rows, (start_lat + end_lat) / 2.0, (start_lon + end_lon) / 2.0
    )
    if not net.u:
        return RouteResponse(
            found=False, message="No logging route segments available near those points."
        )

    splits: dict[int, list[tuple[float, Node]]] = {}  # edge index -> [(t along edge, new node)]
    links: list[tuple[Node, Node, float, float, str]] = []  # (a, b, metres, multiplier, kind)

    # 1. Join road ends that stop just short of another road.
    _bridge_gaps(net, dangling, splits, links, gap_tolerance_m)

    start_node = _node_key(start_lon, start_lat)
    end_node = _node_key(end_lon, end_lat)
    if start_node == end_node:
        lon, lat = start_node
        return RouteResponse(
            found=True,
            distance_m=0.0,
            segment_ids=[],
            geometry={"type": "LineString", "coordinates": [[lon, lat], [lon, lat]]},
            message="Start and end are the same point.",
        )

    # 2. Attach each click to the road: the exact nearest point of each of the closest
    #    separate road networks, so a dead-end stub next to the click can't trap the search.
    start_cands = _snap_candidates(net, start_lat, start_lon)
    if not start_cands:
        return RouteResponse(
            found=False,
            message=f"Start point is too far from any mapped logging route (>{_MAX_SNAP_DISTANCE_M:.0f}m).",
        )
    end_cands = _snap_candidates(net, end_lat, end_lon)
    if not end_cands:
        return RouteResponse(
            found=False,
            message=f"End point is too far from any mapped logging route (>{_MAX_SNAP_DISTANCE_M:.0f}m).",
        )
    for click_node, cands in ((start_node, start_cands), (end_node, end_cands)):
        for _, idx, t, qx, qy in cands:
            target = _attach_point(net, idx, t, qx, qy, splits)
            if target == click_node:
                continue
            dist = _haversine_m(click_node[1], click_node[0], target[1], target[0])
            links.append((click_node, target, dist, _CONNECTOR_MULTIPLIER, "connector"))

    adjacency = _assemble_adjacency(net, splits, links)

    path_nodes, path_edges, total_distance_m, total_resistance = _astar(
        adjacency, start_node, end_node
    )
    if not path_nodes:
        return RouteResponse(
            found=False,
            message="No connected path found between start and end in the logging route network.",
        )

    # Roads touched, in travel order (synthetic gap/connector links have object_id 0).
    segment_ids: list[int] = []
    for edge in path_edges:
        if edge.object_id and (not segment_ids or segment_ids[-1] != edge.object_id):
            segment_ids.append(edge.object_id)

    start_snap_m = path_edges[0].distance_m if path_edges[0].status == "connector" else 0.0
    end_snap_m = path_edges[-1].distance_m if path_edges[-1].status == "connector" else 0.0
    gaps_crossed = sum(1 for e in path_edges if e.status == "gap")

    coordinates = [[lon, lat] for lon, lat in path_nodes]
    return RouteResponse(
        found=True,
        distance_m=round(total_distance_m, 2),
        segment_ids=segment_ids,
        geometry={"type": "LineString", "coordinates": coordinates},
        message=(
            f"A* path found (resistance={total_resistance:.1f}, "
            f"snap_start={start_snap_m:.0f}m, snap_end={end_snap_m:.0f}m, "
            f"gaps_crossed={gaps_crossed}, gap_tolerance={gap_tolerance_m:.0f}m, "
            f"graph_nodes={len(adjacency)})."
        ),
    )


# ---------------------------------------------------------------------------
# Road network (built per request from the rows inside the padded box)
# ---------------------------------------------------------------------------
class _Network:
    """Vertex-level road edges plus a grid index, in local metres for fast geometry."""

    def __init__(self, lat0: float, lon0: float) -> None:
        self.lat0, self.lon0 = lat0, lon0
        self.kx = 111_320.0 * max(math.cos(math.radians(lat0)), 0.01)
        self.ky = 110_574.0
        self.u: list[Node] = []
        self.v: list[Node] = []
        self.meta: list[tuple[int, str, float]] = []  # (object_id, status, multiplier)
        self.x1: list[float] = []
        self.y1: list[float] = []
        self.x2: list[float] = []
        self.y2: list[float] = []
        self.elen: list[float] = []
        self.grid: dict[tuple[int, int], list[int]] = {}
        self.parent: dict[Node, Node] = {}  # union-find over nodes (connected networks)

    def xy(self, node: Node) -> tuple[float, float]:
        return ((node[0] - self.lon0) * self.kx, (node[1] - self.lat0) * self.ky)

    def lonlat(self, x: float, y: float) -> Node:
        return (self.lon0 + x / self.kx, self.lat0 + y / self.ky)

    def find(self, n: Node) -> Node:
        p = self.parent
        r = n
        while True:
            nxt = p.get(r, r)
            if nxt == r:
                break
            r = nxt
        while n != r:
            nxt = p.get(n, n)
            p[n] = r
            n = nxt
        return r

    def union(self, a: Node, b: Node) -> None:
        ra, rb = self.find(a), self.find(b)
        if ra != rb:
            self.parent[ra] = rb

    def add_edge(self, a: Node, b: Node, oid: int, status: str, mult: float) -> None:
        dist = _haversine_m(a[1], a[0], b[1], b[0])
        if dist <= 0:
            return
        pieces = max(1, math.ceil(dist / _MAX_EDGE_M))
        prev = a
        for i in range(1, pieces + 1):
            if i == pieces:
                cur = b
            else:
                t = i / pieces
                cur = _node_key(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)
            if cur != prev:
                self._add_piece(prev, cur, oid, status, mult)
            prev = cur

    def _add_piece(self, a: Node, b: Node, oid: int, status: str, mult: float) -> None:
        idx = len(self.u)
        x1, y1 = self.xy(a)
        x2, y2 = self.xy(b)
        self.u.append(a)
        self.v.append(b)
        self.meta.append((oid, status, mult))
        self.x1.append(x1)
        self.y1.append(y1)
        self.x2.append(x2)
        self.y2.append(y2)
        self.elen.append(math.hypot(x2 - x1, y2 - y1))
        c = _GRID_CELL_M
        for gx in range(math.floor(min(x1, x2) / c), math.floor(max(x1, x2) / c) + 1):
            for gy in range(math.floor(min(y1, y2) / c), math.floor(max(y1, y2) / c) + 1):
                self.grid.setdefault((gx, gy), []).append(idx)
        self.union(a, b)

    def project(self, px: float, py: float, idx: int) -> tuple[float, float, float, float]:
        """Closest point on edge idx to (px, py): returns (t along edge 0..1, qx, qy, distance_m)."""
        x1, y1, x2, y2 = self.x1[idx], self.y1[idx], self.x2[idx], self.y2[idx]
        dx, dy = x2 - x1, y2 - y1
        l2 = dx * dx + dy * dy
        t = 0.0 if l2 == 0 else max(0.0, min(1.0, ((px - x1) * dx + (py - y1) * dy) / l2))
        qx, qy = x1 + t * dx, y1 + t * dy
        return t, qx, qy, math.hypot(px - qx, py - qy)


def _build_network(
    rows: list[dict[str, Any]], lat0: float, lon0: float
) -> tuple[_Network, list[tuple[Node, int]]]:
    """Turn DB rows into vertex-level edges; also return the loose ('dangling') road ends."""
    net = _Network(lat0, lon0)
    node_owner: dict[Node, int] = {}
    shared: set[Node] = set()  # nodes where two different roads meet (already real junctions)
    ends: list[tuple[Node, int]] = []

    for row in rows:
        oid = int(row["objectid"])
        status = _normalize_status(row.get("life_st_cd"))
        mult = _STATUS_MULTIPLIERS.get(status, 2.0)

        for line in _extract_lines_lon_lat(row.get("geojson")):
            nodes: list[Node] = []
            for lon, lat in line:
                n = _node_key(lon, lat)
                if not nodes or n != nodes[-1]:
                    nodes.append(n)
            if len(nodes) < 2:
                continue
            ends.append((nodes[0], oid))
            ends.append((nodes[-1], oid))
            for a, b in zip(nodes, nodes[1:]):
                for n in (a, b):
                    owner = node_owner.get(n)
                    if owner is None:
                        node_owner[n] = oid
                    elif owner != oid:
                        shared.add(n)
                net.add_edge(a, b, oid, status, mult)

    dangling = [(n, oid) for n, oid in ends if n not in shared]
    return net, dangling


def _attach_point(
    net: _Network,
    idx: int,
    t: float,
    qx: float,
    qy: float,
    splits: dict[int, list[tuple[float, Node]]],
) -> Node:
    """Node at parameter t on edge idx: the nearby vertex if very close, else a new split node."""
    length = net.elen[idx]
    if t * length <= _VERTEX_SNAP_M:
        return net.u[idx]
    if (1.0 - t) * length <= _VERTEX_SNAP_M:
        return net.v[idx]
    node = _node_key(*net.lonlat(qx, qy))
    splits.setdefault(idx, []).append((t, node))
    return node


def _bridge_gaps(
    net: _Network,
    dangling: list[tuple[Node, int]],
    splits: dict[int, list[tuple[float, Node]]],
    links: list[tuple[Node, Node, float, float, str]],
    tolerance_m: float,
) -> None:
    """Link every loose road end to the closest *other* road within tolerance_m."""
    reach = max(1, math.ceil(tolerance_m / _GRID_CELL_M))
    done: set[frozenset[Node]] = set()

    for node, oid in dangling:
        px, py = net.xy(node)
        cx, cy = math.floor(px / _GRID_CELL_M), math.floor(py / _GRID_CELL_M)
        best: tuple[float, int, float, float, float] | None = None
        for gx in range(cx - reach, cx + reach + 1):
            for gy in range(cy - reach, cy + reach + 1):
                for idx in net.grid.get((gx, gy), ()):
                    if net.meta[idx][0] == oid:
                        continue  # never bridge a road to itself
                    t, qx, qy, d = net.project(px, py, idx)
                    if d <= tolerance_m and (best is None or d < best[0]):
                        best = (d, idx, t, qx, qy)
        if best is None:
            continue

        _, idx, t, qx, qy = best
        target = _attach_point(net, idx, t, qx, qy, splits)
        key = frozenset((node, target))
        if target == node or key in done:
            continue
        done.add(key)
        dist = _haversine_m(node[1], node[0], target[1], target[0])
        links.append((node, target, dist, _GAP_MULTIPLIER, "gap"))
        net.union(node, net.u[idx])


def _ring_cells(cx: int, cy: int, ring: int):
    if ring == 0:
        yield (cx, cy)
        return
    for dx in range(-ring, ring + 1):
        yield (cx + dx, cy - ring)
        yield (cx + dx, cy + ring)
    for dy in range(-ring + 1, ring):
        yield (cx - ring, cy + dy)
        yield (cx + ring, cy + dy)


def _snap_candidates(
    net: _Network, lat: float, lon: float
) -> list[tuple[float, int, float, float, float]]:
    """
    Closest point on the road for each of the nearest separate road networks.
    Returns [(distance_m, edge_idx, t, qx, qy)], nearest first.
    """
    px, py = net.xy((lon, lat))
    c = _GRID_CELL_M
    cx, cy = math.floor(px / c), math.floor(py / c)
    max_ring = int(_MAX_SNAP_DISTANCE_M // c) + 2
    k = _MAX_CANDIDATE_COMPONENTS

    best: dict[Node, tuple[float, int, float, float, float]] = {}
    seen: set[int] = set()
    for ring in range(max_ring + 1):
        # Nothing in this ring can be closer than (ring - 1) cells, so stop once we have k.
        if len(best) >= k:
            kth = sorted(v[0] for v in best.values())[k - 1]
            if kth <= (ring - 1) * c:
                break
        for cell in _ring_cells(cx, cy, ring):
            for idx in net.grid.get(cell, ()):
                if idx in seen:
                    continue
                seen.add(idx)
                t, qx, qy, d = net.project(px, py, idx)
                if d > _MAX_SNAP_DISTANCE_M:
                    continue
                root = net.find(net.u[idx])
                cur = best.get(root)
                if cur is None or d < cur[0]:
                    best[root] = (d, idx, t, qx, qy)
    ranked = sorted(best.values())
    if not ranked:
        return []
    # Don't let a click hop across open ground to a road that is much farther than the closest one.
    limit = ranked[0][0] + _CANDIDATE_SLACK_M
    return [cand for cand in ranked if cand[0] <= limit][:k]


def _assemble_adjacency(
    net: _Network,
    splits: dict[int, list[tuple[float, Node]]],
    links: list[tuple[Node, Node, float, float, str]],
) -> dict[Node, list[_Edge]]:
    """Final graph: road edges (split where needed) plus the gap and connector links."""
    adjacency: dict[Node, list[_Edge]] = {}

    def add(a: Node, b: Node, dist: float, mult: float, oid: int, status: str) -> None:
        cost = dist * mult
        adjacency.setdefault(a, []).append(_Edge(b, dist, cost, oid, status))
        adjacency.setdefault(b, []).append(_Edge(a, dist, cost, oid, status))

    for idx in range(len(net.u)):
        oid, status, mult = net.meta[idx]
        pts = [net.u[idx]]
        extra = splits.get(idx)
        if extra:
            extra.sort(key=lambda s: s[0])
            pts.extend(node for _, node in extra)
        pts.append(net.v[idx])
        for a, b in zip(pts, pts[1:]):
            if a == b:
                continue
            d = _haversine_m(a[1], a[0], b[1], b[0])
            if d > 0:
                add(a, b, d, mult, oid, status)

    for a, b, dist, mult, kind in links:
        if a != b and dist >= 0:
            add(a, b, dist, mult, 0, kind)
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


def _node_key(lon: float, lat: float) -> Node:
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


def _astar(
    adjacency: dict[Node, list[_Edge]],
    start: Node,
    goal: Node,
) -> tuple[list[Node], list[_Edge], float, float]:
    """
    A* search minimizing edge resistance_cost.
    Heuristic h(n) = haversine_m(n, goal) * _MIN_RESISTANCE is admissible
    because every edge costs at least distance_m * _MIN_RESISTANCE.
    """
    open_heap: list[tuple[float, float, Node]] = []
    start_h = _haversine_m(start[1], start[0], goal[1], goal[0]) * _MIN_RESISTANCE
    heapq.heappush(open_heap, (start_h, 0.0, start))

    came_from_node: dict[Node, Node] = {}
    came_from_edge: dict[Node, _Edge] = {}
    g_score: dict[Node, float] = {start: 0.0}
    closed: set[Node] = set()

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
    came_from_node: dict[Node, Node],
    came_from_edge: dict[Node, _Edge],
    start: Node,
    goal: Node,
    total_resistance: float,
) -> tuple[list[Node], list[_Edge], float, float]:
    nodes: list[Node] = [goal]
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
