"""POST /route: lowest-resistance route between two points, built per request from nearby roads.

Roads inside a padded box around start/end are loaded into a graph and A* minimises status-weighted
length. Road ends that stop a few metres short of another road are bridged (a strict tolerance first,
a looser one only if no route exists). Each click attaches to the exact nearest point of the closest
separate road networks, never hopping far across open ground, and the returned line starts and ends
exactly on those points. Draw `geometry`; `segment_ids` lists the roads touched (partly or fully).
"""

import asyncio
import heapq
import json
import math
from dataclasses import dataclass
from itertools import groupby
from typing import Any, NamedTuple

import asyncpg
from fastapi import APIRouter, Depends

from ..database import get_pool
from ..schemas import RouteRequest, RouteResponse

router = APIRouter(prefix="/route", tags=["routing"])

Node = tuple[float, float]  # (lon, lat), rounded so shared junctions get the same key

# Resistance weights ("path of least resistance"): lower = preferred, higher = penalized.
_STATUS_MULTIPLIERS = {"expired": 1.35, "current": 2.5, "pending": 5.0, "unknown": 2.0}
_STATUS_ALIASES = {
    "active": "current", "open": "current", "planned": "pending", "proposed": "pending",
    **dict.fromkeys(("inactive", "closed", "decommissioned", "retired", "old"), "expired"),
}

# Gaps, snapping and topology tuning
_GAP_TOLERANCE_TIERS_M = (15.0, 60.0)  # a road end this close to another road joins it; strict first
_GAP_MULTIPLIER = 3.0  # crossing a gap costs this x its length (real junctions are preferred)
_CONNECTOR_MULTIPLIER = 3.0  # same for the hop from a click onto the road
_CANDIDATE_SLACK_M = 60.0  # a click attaches only to networks this much farther than the closest
_MAX_CANDIDATES = 4  # separate road networks a click may attach to
_MAX_SNAP_DISTANCE_M = 2_500.0
_MAX_EDGE_M = 400.0  # long straight pieces are subdivided so snapping stays precise
_VERTEX_SNAP_M = 0.5  # a projection this close to a vertex just uses the vertex
_GRID_CELL_M = 60.0  # spatial index cell size
_NODE_PRECISION = 6  # ~0.11 m rounding key for shared junctions
# A* heuristic uses the cheapest cost per metre of any edge type, so it stays admissible.
_MIN_RESISTANCE = min(*_STATUS_MULTIPLIERS.values(), _GAP_MULTIPLIER, _CONNECTOR_MULTIPLIER)

# Area filter. Loading the whole table (every road in BC) on each request was far too slow on
# Vercel serverless, where an in-memory cache rarely survives between calls. Instead we only load
# roads inside a box around start and end, padded so the route can wander off the straight line,
# and retry once with a bigger box if no path is found.
_MAX_STRAIGHT_LINE_M = 150_000.0
_PAD_ATTEMPTS = ((0.3, 5_000.0), (0.8, 15_000.0))  # (fraction of start-end distance, min padding m)
_ROUTES_TABLE = "public.road_segments"


class _Edge(NamedTuple):
    to_node: Node
    distance_m: float
    resistance_cost: float
    object_id: int  # 0 for gap links and click connectors
    status: str  # "gap" / "connector" mark those synthetic links


@dataclass(slots=True)
class _Piece:
    """One straight stretch of road; p1/p2 are its ends in local metres."""

    u: Node
    v: Node
    oid: int
    status: str
    mult: float
    p1: tuple[float, float]
    p2: tuple[float, float]
    length: float

    def project(self, px: float, py: float) -> tuple[float, float, float, float]:
        """Closest point on this piece to (px, py): (t along it 0..1, qx, qy, distance_m)."""
        (x1, y1), (x2, y2) = self.p1, self.p2
        dx, dy = x2 - x1, y2 - y1
        l2 = dx * dx + dy * dy
        t = max(0.0, min(1.0, ((px - x1) * dx + (py - y1) * dy) / l2)) if l2 else 0.0
        qx, qy = x1 + t * dx, y1 + t * dy
        return t, qx, qy, math.hypot(px - qx, py - qy)


@router.post("", response_model=RouteResponse)
async def route(body: RouteRequest, pool: asyncpg.Pool = Depends(get_pool)) -> RouteResponse:
    """Endpoint: extracts start/end coordinates and delegates to find_route()."""
    return await find_route(pool, body.start.lat, body.start.lon, body.end.lat, body.end.lon)


async def find_route(
    pool: asyncpg.Pool, start_lat: float, start_lon: float, end_lat: float, end_lon: float
) -> RouteResponse:
    """Find the lowest-resistance path across database logging routes."""
    if not (_is_valid_lat_lon(start_lat, start_lon) and _is_valid_lat_lon(end_lat, end_lon)):
        return RouteResponse(found=False, message="Invalid start or end latitude/longitude.")
    straight_m = _haversine_m(start_lat, start_lon, end_lat, end_lon)
    if straight_m > _MAX_STRAIGHT_LINE_M:
        return RouteResponse(
            found=False,
            message=f"Start and end are too far apart (>{_MAX_STRAIGHT_LINE_M / 1000:.0f} km).",
        )

    last_failure = "No logging route segments near those points."
    for fraction, min_pad_m in _PAD_ATTEMPTS:
        rows = await _load_rows(
            pool, start_lat, start_lon, end_lat, end_lon, max(min_pad_m, straight_m * fraction)
        )
        if not rows:
            continue
        for tolerance_m in _GAP_TOLERANCE_TIERS_M:
            # Graph building and A* are CPU work; run them off the event loop so other requests
            # (e.g. /segments/search) keep being served meanwhile.
            result = await asyncio.to_thread(
                _route_on_rows, rows, start_lat, start_lon, end_lat, end_lon, tolerance_m
            )
            if result.found:
                return result
            last_failure = result.message or last_failure
            # Only a disconnected network is worth a looser tolerance or a bigger box; a snap
            # failure (point far from any road) can't be fixed by either.
            if not last_failure.startswith("No connected path"):
                return result
    return RouteResponse(found=False, message=last_failure)


def _route_on_rows(
    rows: list[dict[str, Any]],
    start_lat: float,
    start_lon: float,
    end_lat: float,
    end_lon: float,
    gap_tolerance_m: float = _GAP_TOLERANCE_TIERS_M[0],
) -> RouteResponse:
    net = _Network((start_lat + end_lat) / 2.0, (start_lon + end_lon) / 2.0)
    dangling = net.load(rows)
    if not net.pieces:
        return RouteResponse(found=False, message="No logging route segments available near those points.")

    links: list[tuple[Node, Node, float, float, str]] = []  # (a, b, metres, multiplier, kind)
    net.bridge_gaps(dangling, gap_tolerance_m, links)

    start_node, end_node = _node_key(start_lon, start_lat), _node_key(end_lon, end_lat)
    if start_node == end_node:
        return RouteResponse(
            found=True,
            distance_m=0.0,
            segment_ids=[],
            geometry={"type": "LineString", "coordinates": [list(start_node), list(start_node)]},
            message="Start and end are the same point.",
        )

    # Attach each click to the road: the exact nearest point of each of the closest separate
    # networks, so a dead-end stub next to the click can't trap the search.
    for label, node, lat, lon in (
        ("Start", start_node, start_lat, start_lon),
        ("End", end_node, end_lat, end_lon),
    ):
        candidates = net.snap_candidates(lat, lon)
        if not candidates:
            return RouteResponse(
                found=False,
                message=(
                    f"{label} point is too far from any mapped logging route "
                    f"(>{_MAX_SNAP_DISTANCE_M:.0f}m)."
                ),
            )
        for _, piece, t, qx, qy in candidates:
            target = net.attach(piece, t, qx, qy)
            if target != node:
                links.append((node, target, _dist_m(node, target), _CONNECTOR_MULTIPLIER, "connector"))

    adjacency = net.adjacency(links)
    path_nodes, path_edges, total_distance_m, total_resistance = _astar(adjacency, start_node, end_node)
    if not path_nodes:
        return RouteResponse(
            found=False,
            message="No connected path found between start and end in the logging route network.",
        )

    segment_ids: list[int] = []  # roads touched, in travel order (links have object_id 0)
    for edge in path_edges:
        if edge.object_id and (not segment_ids or segment_ids[-1] != edge.object_id):
            segment_ids.append(edge.object_id)
    hop_m = lambda e: e.distance_m if e.status == "connector" else 0.0  # noqa: E731

    return RouteResponse(
        found=True,
        distance_m=round(total_distance_m, 2),
        segment_ids=segment_ids,
        geometry={"type": "LineString", "coordinates": [list(n) for n in path_nodes]},
        message=(
            f"A* path found (resistance={total_resistance:.1f}, "
            f"snap_start={hop_m(path_edges[0]):.0f}m, snap_end={hop_m(path_edges[-1]):.0f}m, "
            f"gaps_crossed={sum(e.status == 'gap' for e in path_edges)}, "
            f"gap_tolerance={gap_tolerance_m:.0f}m, graph_nodes={len(adjacency)})."
        ),
    )


class _Network:
    """Vertex-level road pieces plus a grid index, in local metres for fast geometry."""

    def __init__(self, lat0: float, lon0: float) -> None:
        self.lat0, self.lon0 = lat0, lon0
        self.kx = 111_320.0 * max(math.cos(math.radians(lat0)), 0.01)
        self.ky = 110_574.0
        self.pieces: list[_Piece] = []
        self.grid: dict[tuple[int, int], list[_Piece]] = {}
        self.splits: dict[int, list[tuple[float, Node]]] = {}  # id(piece) -> [(t along piece, new node)]
        self.parent: dict[Node, Node] = {}  # union-find over nodes = connected road networks

    def xy(self, node: Node) -> tuple[float, float]:
        return ((node[0] - self.lon0) * self.kx, (node[1] - self.lat0) * self.ky)

    def find(self, n: Node) -> Node:
        p = self.parent
        while (m := p.get(n, n)) != n:
            p[n] = p.get(m, m)  # path halving
            n = p[n]
        return n

    def union(self, a: Node, b: Node) -> None:
        self.parent[self.find(a)] = self.find(b)

    def load(self, rows: list[dict[str, Any]]) -> list[tuple[Node, int]]:
        """Add every road; return the loose ("dangling") road ends that touch no other road."""
        owner: dict[Node, int] = {}
        shared: set[Node] = set()  # nodes where two different roads meet (real junctions already)
        ends: list[tuple[Node, int]] = []
        for row in rows:
            oid = int(row["objectid"])
            status = _normalize_status(row.get("life_st_cd"))
            for line in _lines(row.get("geojson")):
                nodes = [k for k, _ in groupby(_node_key(*pt) for pt in line)]  # drop repeats
                if len(nodes) < 2:
                    continue
                ends += [(nodes[0], oid), (nodes[-1], oid)]
                for a, b in zip(nodes, nodes[1:]):
                    shared.update(n for n in (a, b) if owner.setdefault(n, oid) != oid)
                    self._add_edge(a, b, oid, status)
        return [(n, oid) for n, oid in ends if n not in shared]

    def _add_edge(self, a: Node, b: Node, oid: int, status: str) -> None:
        """Add a->b as pieces of at most _MAX_EDGE_M so snapping stays precise."""
        k = max(1, math.ceil(_dist_m(a, b) / _MAX_EDGE_M))
        mid = (_node_key(a[0] + (b[0] - a[0]) * i / k, a[1] + (b[1] - a[1]) * i / k) for i in range(1, k))
        pts = [a, *mid, b]
        for u, v in zip(pts, pts[1:]):
            if u == v:
                continue
            (x1, y1), (x2, y2) = self.xy(u), self.xy(v)
            piece = _Piece(u, v, oid, status, _STATUS_MULTIPLIERS.get(status, 2.0),
                           (x1, y1), (x2, y2), math.hypot(x2 - x1, y2 - y1))
            self.pieces.append(piece)
            c = _GRID_CELL_M
            for gx in range(math.floor(min(x1, x2) / c), math.floor(max(x1, x2) / c) + 1):
                for gy in range(math.floor(min(y1, y2) / c), math.floor(max(y1, y2) / c) + 1):
                    self.grid.setdefault((gx, gy), []).append(piece)
            self.union(u, v)

    def attach(self, piece: _Piece, t: float, qx: float, qy: float) -> Node:
        """Node at parameter t on a piece: a nearby vertex if very close, else a new split node."""
        if t * piece.length <= _VERTEX_SNAP_M:
            return piece.u
        if (1.0 - t) * piece.length <= _VERTEX_SNAP_M:
            return piece.v
        node = _node_key(self.lon0 + qx / self.kx, self.lat0 + qy / self.ky)
        self.splits.setdefault(id(piece), []).append((t, node))
        return node

    def bridge_gaps(self, dangling: list[tuple[Node, int]], tolerance_m: float, links: list) -> None:
        """Link every loose road end to the closest *other* road within tolerance_m."""
        reach = max(1, math.ceil(tolerance_m / _GRID_CELL_M))
        done: set[frozenset[Node]] = set()
        for node, oid in dangling:
            px, py = self.xy(node)
            cx, cy = math.floor(px / _GRID_CELL_M), math.floor(py / _GRID_CELL_M)
            best: tuple[float, _Piece, float, float, float] | None = None
            for gx in range(cx - reach, cx + reach + 1):
                for gy in range(cy - reach, cy + reach + 1):
                    for piece in self.grid.get((gx, gy), ()):
                        if piece.oid == oid:
                            continue  # never bridge a road to itself
                        t, qx, qy, d = piece.project(px, py)
                        if d <= tolerance_m and (best is None or d < best[0]):
                            best = (d, piece, t, qx, qy)
            if best is None:
                continue
            _, piece, t, qx, qy = best
            target = self.attach(piece, t, qx, qy)
            if target == node or frozenset((node, target)) in done:
                continue
            done.add(frozenset((node, target)))
            links.append((node, target, _dist_m(node, target), _GAP_MULTIPLIER, "gap"))
            self.union(node, piece.u)

    def snap_candidates(self, lat: float, lon: float) -> list[tuple[float, _Piece, float, float, float]]:
        """Closest road point of each of the nearest separate road networks: [(d, piece, t, qx, qy)]."""
        px, py = self.xy((lon, lat))
        c = _GRID_CELL_M
        cx, cy = math.floor(px / c), math.floor(py / c)
        best: dict[Node, tuple[float, _Piece, float, float, float]] = {}
        seen: set[int] = set()
        for ring in range(int(_MAX_SNAP_DISTANCE_M // c) + 3):
            # Nothing in this ring is closer than (ring - 1) cells: stop once we have enough networks.
            if len(best) >= _MAX_CANDIDATES:
                if sorted(v[0] for v in best.values())[_MAX_CANDIDATES - 1] <= (ring - 1) * c:
                    break
            for dx in range(-ring, ring + 1):
                for dy in ((-ring, ring) if abs(dx) < ring else range(-ring, ring + 1)):  # ring perimeter
                    for piece in self.grid.get((cx + dx, cy + dy), ()):
                        if id(piece) in seen:
                            continue
                        seen.add(id(piece))
                        t, qx, qy, d = piece.project(px, py)
                        if d > _MAX_SNAP_DISTANCE_M:
                            continue
                        root = self.find(piece.u)
                        if root not in best or d < best[root][0]:
                            best[root] = (d, piece, t, qx, qy)
        ranked = sorted(best.values(), key=lambda cand: cand[0])
        # Don't let a click hop across open ground to a road much farther than the closest one.
        if not ranked:
            return []
        return [cand for cand in ranked if cand[0] <= ranked[0][0] + _CANDIDATE_SLACK_M][:_MAX_CANDIDATES]

    def adjacency(self, links: list) -> dict[Node, list[_Edge]]:
        """Final graph: road pieces (split where needed) plus the gap and connector links."""
        adj: dict[Node, list[_Edge]] = {}

        def add(a: Node, b: Node, dist: float, mult: float, oid: int, status: str) -> None:
            adj.setdefault(a, []).append(_Edge(b, dist, dist * mult, oid, status))
            adj.setdefault(b, []).append(_Edge(a, dist, dist * mult, oid, status))

        for p in self.pieces:
            extra = self.splits.get(id(p))
            pts = [p.u, *(node for _, node in sorted(extra)), p.v] if extra else (p.u, p.v)
            for a, b in zip(pts, pts[1:]):
                if a != b:
                    add(a, b, _dist_m(a, b), p.mult, p.oid, p.status)
        for a, b, dist, mult, kind in links:
            if a != b:
                add(a, b, dist, mult, 0, kind)
        return adj


async def _load_rows(
    pool: asyncpg.Pool, start_lat: float, start_lon: float, end_lat: float, end_lon: float, pad_m: float
) -> list[dict[str, Any]]:
    """Roads inside a padded box around start and end; the && filter uses the GIST index on GEOM."""
    pad_lat = pad_m / 111_000.0
    pad_lon = pad_m / (111_000.0 * max(math.cos(math.radians((start_lat + end_lat) / 2.0)), 0.01))
    box = (
        max(-180.0, min(start_lon, end_lon) - pad_lon), max(-90.0, min(start_lat, end_lat) - pad_lat),
        min(180.0, max(start_lon, end_lon) + pad_lon), min(90.0, max(start_lat, end_lat) + pad_lat),
    )
    query = f"""
        SELECT "OBJECTID" AS objectid, "LIFE_ST_CD" AS life_st_cd, ST_AsGeoJSON("GEOM") AS geojson
        FROM {_ROUTES_TABLE}
        WHERE "GEOM" IS NOT NULL
          AND "GEOM" && ST_MakeEnvelope($1::float8, $2::float8, $3::float8, $4::float8, 4326)
    """
    async with pool.acquire() as conn:
        return [dict(r) for r in await conn.fetch(query, *box)]


def _lines(raw_geojson: Any) -> list[list[tuple[float, float]]]:
    """LineString / MultiLineString GeoJSON -> lists of valid (lon, lat) points (2+ per line)."""
    try:
        geom = json.loads(raw_geojson) if isinstance(raw_geojson, str) else raw_geojson
    except ValueError:
        return []
    if not isinstance(geom, dict) or not isinstance(geom.get("coordinates"), list):
        return []
    coords = geom["coordinates"]
    parts = {"LineString": [coords], "MultiLineString": coords}.get(geom.get("type"), [])
    lines = []
    for part in parts:
        pts = [q for p in part if (q := _point(p))] if isinstance(part, list) else []
        if len(pts) >= 2:
            lines.append(pts)
    return lines


def _point(p: Any) -> tuple[float, float] | None:
    try:
        lon, lat = float(p[0]), float(p[1])
    except (TypeError, ValueError, IndexError):
        return None
    return (lon, lat) if _is_valid_lat_lon(lat, lon) else None


def _astar(
    adj: dict[Node, list[_Edge]], start: Node, goal: Node
) -> tuple[list[Node], list[_Edge], float, float]:
    """
    A* minimising resistance_cost. Returns (nodes, edges, distance_m, resistance), empty if no path.
    The heuristic haversine(n, goal) * _MIN_RESISTANCE is admissible: every edge costs at least that.
    """
    h = lambda n: _dist_m(n, goal) * _MIN_RESISTANCE  # noqa: E731
    heap = [(h(start), 0.0, start)]
    g = {start: 0.0}
    came: dict[Node, tuple[Node, _Edge]] = {}
    closed: set[Node] = set()
    while heap:
        _, cur_g, cur = heapq.heappop(heap)
        if cur in closed:
            continue
        if cur == goal:
            break
        closed.add(cur)
        for edge in adj.get(cur, ()):
            nxt, new_g = edge.to_node, cur_g + edge.resistance_cost
            if nxt not in closed and new_g < g.get(nxt, math.inf):
                g[nxt] = new_g
                came[nxt] = (cur, edge)
                heapq.heappush(heap, (new_g + h(nxt), new_g, nxt))
    if goal not in came:
        return [], [], 0.0, 0.0

    nodes, edges = [goal], []
    while nodes[-1] != start:
        prev, edge = came[nodes[-1]]
        edges.append(edge)
        nodes.append(prev)
    nodes.reverse()
    edges.reverse()
    return nodes, edges, sum(e.distance_m for e in edges), g[goal]


def _normalize_status(value: Any) -> str:
    s = str(value or "").strip().lower()
    return _STATUS_ALIASES.get(s, s) or "unknown"


def _node_key(lon: float, lat: float) -> Node:
    return (round(lon, _NODE_PRECISION), round(lat, _NODE_PRECISION))


def _is_valid_lat_lon(lat: float, lon: float) -> bool:
    return math.isfinite(lat) and math.isfinite(lon) and abs(lat) <= 90.0 and abs(lon) <= 180.0


def _dist_m(a: Node, b: Node) -> float:
    """Distance in metres between two (lon, lat) nodes."""
    return _haversine_m(a[1], a[0], b[1], b[0])


def _haversine_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Great-circle distance in metres between two WGS84 points."""
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dl = math.radians(lon2 - lon1)
    h = math.sin((p2 - p1) / 2.0) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2.0) ** 2
    return 12_742_000.0 * math.asin(min(1.0, math.sqrt(h)))
