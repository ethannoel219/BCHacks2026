/**
 * Directions along logging roads.
 *
 * Wired to the real backend: POST {API_BASE_URL}/route finds the lowest-resistance
 * path across the logging-road network (see backend/app/routers/routing.py). That
 * endpoint returns the path as one combined line plus the ordered OBJECTIDs it used,
 * but not each segment's name/status, so we fetch those separately (fetchRoadsByIds)
 * and split the combined line back into per-road legs for the steps list.
 */
import { API_BASE_URL, fetchRoadsByIds, type RoadFeature } from "@/lib/roads";
 
export type Endpoint = { lng: number; lat: number; label: string };
 
export type RouteLeg = {
  kind: "road" | "connector";
  name: string;
  status: string | null;
  length_m: number;
  road_id?: string;
  coordinates: [number, number][];
};
 
export type RouteResult = {
  distance_m: number;
  duration_s: number;
  legs: RouteLeg[];
  bbox: [number, number, number, number];
  preview: boolean;
};
 
export const ROAD_KMH = 30;
export const FOOT_KMH = 4;
/** Keep in sync with _MAX_STRAIGHT_LINE_M in backend/app/routers/routing.py. */
const MAX_DISTANCE_M = 150_000;
const ROUTE_TIMEOUT_MS = 25_000;
/** Below this, "snapped to the nearest road" isn't worth showing as its own connector leg. */
const MIN_CONNECTOR_M = 5;
 
export function haversine(a: [number, number], b: [number, number]): number {
  const r = 6_371_000;
  const [lon1, lat1] = a;
  const [lon2, lat2] = b;
  const p1 = (lat1 * Math.PI) / 180;
  const p2 = (lat2 * Math.PI) / 180;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dLon / 2) ** 2;
  return 2 * r * Math.asin(Math.min(1, Math.sqrt(h)));
}
 
function lineLength(coords: [number, number][]): number {
  let total = 0;
  for (let i = 1; i < coords.length; i++) total += haversine(coords[i - 1], coords[i]);
  return total;
}
 
function bboxOf(coords: [number, number][]): [number, number, number, number] {
  let minLng = Infinity, minLat = Infinity, maxLng = -Infinity, maxLat = -Infinity;
  for (const [lng, lat] of coords) {
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }
  return [minLng, minLat, maxLng, maxLat];
}
 
function travelSeconds(lengthM: number, kmh: number): number {
  return (lengthM / 1000 / kmh) * 3600;
}
 
/** Flattens LineString/MultiLineString GeoJSON into one coordinate list (good enough for a leg's drawn path). */
function geometryCoords(geometry: RoadFeature["geometry"] | null | undefined): [number, number][] {
  if (!geometry) return [];
  if (geometry.type === "LineString") return geometry.coordinates as [number, number][];
  if (geometry.type === "MultiLineString") {
    return (geometry.coordinates as number[][][]).flat() as [number, number][];
  }
  return [];
}
 
type Projection = {
  point: [number, number];
  /** Index of the vertex the projected point comes after. */
  segIndex: number;
  /** 0..1 along that vertex-to-vertex piece. */
  t: number;
};
 
/** Closest point on a polyline to `pt` (local equirectangular math, fine at road scale). */
function projectOntoLine(pt: [number, number], coords: [number, number][]): Projection {
  const kx = Math.cos((pt[1] * Math.PI) / 180);
  let best: Projection = { point: coords[0], segIndex: 0, t: 0 };
  let bestD = Infinity;
  for (let i = 0; i < coords.length - 1; i++) {
    const [ax, ay] = coords[i];
    const [bx, by] = coords[i + 1];
    const dx = (bx - ax) * kx;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let t = len2 === 0 ? 0 : ((pt[0] - ax) * kx * dx + (pt[1] - ay) * dy) / len2;
    t = Math.max(0, Math.min(1, t));
    const px = ax + (bx - ax) * t;
    const py = ay + (by - ay) * t;
    const ex = (pt[0] - px) * kx;
    const ey = pt[1] - py;
    const d = ex * ex + ey * ey;
    if (d < bestD) {
      bestD = d;
      best = { point: [px, py], segIndex: i, t };
    }
  }
  return best;
}
 
function dedupeConsecutive(coords: [number, number][]): [number, number][] {
  return coords.filter((c, i) => i === 0 || c[0] !== coords[i - 1][0] || c[1] !== coords[i - 1][1]);
}
 
/** The part of `coords` between two projected points, ordered from `a` to `b`. */
function sliceBetween(coords: [number, number][], a: Projection, b: Projection): [number, number][] {
  if (a.segIndex + a.t > b.segIndex + b.t) return sliceBetween(coords, b, a).reverse();
  return dedupeConsecutive([a.point, ...coords.slice(a.segIndex + 1, b.segIndex + 1), b.point]);
}
 
/**
 * The backend routes over whole road segments, so the first and last ones usually stick out
 * past the pins. Orient the segments end-to-end, then cut the first one to begin at the start
 * pin and the last one to finish at the end pin. Middle segments are used in full.
 */
function orientAndTrim(
  chains: [number, number][][],
  startPt: [number, number],
  endPt: [number, number],
): [number, number][][] {
  const n = chains.length;
  if (n === 1) {
    const c = chains[0];
    return [sliceBetween(c, projectOntoLine(startPt, c), projectOntoLine(endPt, c))];
  }
 
  // First segment: its exit is whichever end is closest to the second segment.
  const ends = (c: [number, number][]) => [c[0], c[c.length - 1]];
  let bestD = Infinity;
  let exitIsFirst = false;
  ends(chains[0]).forEach((a, i) => {
    for (const b of ends(chains[1])) {
      const d = haversine(a, b);
      if (d < bestD) {
        bestD = d;
        exitIsFirst = i === 0;
      }
    }
  });
  const out: [number, number][][] = [exitIsFirst ? [...chains[0]].reverse() : chains[0]];
 
  // Each following segment starts at the end nearest where the previous one finished.
  for (let i = 1; i < n; i++) {
    const c = chains[i];
    const prev = out[i - 1];
    const prevExit = prev[prev.length - 1];
    out.push(haversine(prevExit, c[0]) <= haversine(prevExit, c[c.length - 1]) ? c : [...c].reverse());
  }
 
  const sp = projectOntoLine(startPt, out[0]);
  out[0] = dedupeConsecutive([sp.point, ...out[0].slice(sp.segIndex + 1)]);
  const last = out[n - 1];
  const ep = projectOntoLine(endPt, last);
  out[n - 1] = dedupeConsecutive([...last.slice(0, ep.segIndex + 1), ep.point]);
  return out;
}
 
type RouteApiResponse = {
  found: boolean;
  distance_m?: number | null;
  segment_ids?: number[];
  geometry?: { type: "LineString"; coordinates: [number, number][] } | null;
  message?: string | null;
};
 
export async function fetchRoute(
  start: Endpoint,
  end: Endpoint,
  { signal }: { signal?: AbortSignal } = {},
): Promise<RouteResult> {
  const startPt: [number, number] = [start.lng, start.lat];
  const endPt: [number, number] = [end.lng, end.lat];
 
  if (haversine(startPt, endPt) < 30) {
    throw new Error("Start and end are the same place.");
  }
  if (haversine(startPt, endPt) > MAX_DISTANCE_M) {
    throw new Error("Those points are too far apart. Try points within 150 km.");
  }
  if (!API_BASE_URL) {
    throw new Error("NEXT_PUBLIC_API_BASE_URL is not set, so directions aren't available yet.");
  }
 
  // Give up after ROUTE_TIMEOUT_MS so a slow backend shows an error instead of spinning
  // forever. Still respects the caller's signal (a new route request cancels this one).
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), ROUTE_TIMEOUT_MS);
  const onCallerAbort = () => timeout.abort();
  signal?.addEventListener("abort", onCallerAbort);
 
  let body: RouteApiResponse;
  try {
    const res = await fetch(`${API_BASE_URL}/route`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        start: { lat: start.lat, lon: start.lng },
        end: { lat: end.lat, lon: end.lng },
      }),
      signal: timeout.signal,
    });
    if (!res.ok) throw new Error(`Directions failed (server error ${res.status}).`);
    body = (await res.json()) as RouteApiResponse;
  } catch (err) {
    // Caller cancelled (e.g. the user moved a pin): rethrow as-is so the UI ignores it.
    if (signal?.aborted) throw err;
    if (timeout.signal.aborted) {
      throw new Error("Directions took too long. Try points closer together.");
    }
    throw err;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onCallerAbort);
  }
  if (!body.found || !body.geometry) {
    throw new Error(body.message || "No route found between those points.");
  }
 
  const pathCoords = body.geometry.coordinates;
  const segmentIds = body.segment_ids ?? [];
  const roadsById = new Map<number, RoadFeature>();
  if (segmentIds.length) {
    const roads = await fetchRoadsByIds(segmentIds, signal);
    for (const r of roads) roadsById.set(r.properties.object_id, r);
  }
 
  // One leg per road OBJECTID, in the order the path used them. The backend gives us whole
  // segments, so when every segment has geometry we trim the first/last to the pins and draw
  // only the A -> B stretch. If any geometry is missing we can't trim reliably, so we fall
  // back to the untrimmed behaviour.
  const rawCoords = segmentIds.map((id) => geometryCoords(roadsById.get(id)?.geometry));
  const canTrim = rawCoords.length > 0 && rawCoords.every((c) => c.length >= 2);
  const finalCoords = canTrim ? orientAndTrim(rawCoords, startPt, endPt) : rawCoords;
 
  const roadLegs: RouteLeg[] = segmentIds.map((id, i) => {
    const road = roadsById.get(id);
    const coords = finalCoords[i];
    const wasTrimmed = canTrim && (i === 0 || i === segmentIds.length - 1);
    return {
      kind: "road",
      name: road?.properties.name || `Road ${id}`,
      status: road ? String(road.properties.status ?? "") || null : null,
      length_m: wasTrimmed
        ? lineLength(coords)
        : road?.properties.length_m ?? (coords.length ? lineLength(coords) : 0),
      road_id: String(id),
      coordinates: coords.length ? coords : [pathCoords[0], pathCoords[pathCoords.length - 1]],
    };
  });
 
  // Show any gap between a pin and where it meets the road as a connector leg, so the UI
  // doesn't look like the road teleports to the pin.
  const legs: RouteLeg[] = [];
  const firstRoadPt = roadLegs[0]?.coordinates[0] ?? pathCoords[0];
  const lastLegCoords = roadLegs[roadLegs.length - 1]?.coordinates;
  const lastRoadPt = lastLegCoords?.[lastLegCoords.length - 1] ?? pathCoords[pathCoords.length - 1];
  const startGapM = firstRoadPt ? haversine(startPt, firstRoadPt) : 0;
  const endGapM = lastRoadPt ? haversine(endPt, lastRoadPt) : 0;
 
  if (startGapM > MIN_CONNECTOR_M) {
    legs.push({
      kind: "connector",
      name: "Off-road to the nearest road",
      status: null,
      length_m: startGapM,
      coordinates: [startPt, firstRoadPt],
    });
  }
  legs.push(...roadLegs);
  if (endGapM > MIN_CONNECTOR_M) {
    legs.push({
      kind: "connector",
      name: "Off-road to your destination",
      status: null,
      length_m: endGapM,
      coordinates: [lastRoadPt, endPt],
    });
  }
 
  // Trimmed legs no longer add up to the backend's whole-segment distance, so sum them.
  const roadDistanceM = canTrim
    ? roadLegs.reduce((sum, l) => sum + l.length_m, 0)
    : body.distance_m ?? lineLength(pathCoords);
  const totalDistanceM = roadDistanceM + startGapM + endGapM;
  const duration_s =
    travelSeconds(roadDistanceM, ROAD_KMH) + travelSeconds(startGapM + endGapM, FOOT_KMH);
 
  return {
    distance_m: Math.round(totalDistanceM),
    duration_s,
    legs,
    bbox: bboxOf([startPt, endPt, ...legs.flatMap((l) => l.coordinates)]),
    preview: false,
  };
}
 