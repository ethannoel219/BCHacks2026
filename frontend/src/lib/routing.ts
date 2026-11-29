/**
 * Directions along logging roads.
 *
 * TEMPORARY: the backend has no routing endpoint yet, so `fetchRoute` builds a believable
 * SAMPLE route (a winding line between the two points, split into a few road legs).
 * Every result it returns has `preview: true`, and the UI says it's a sample.
 *
 * When the backend is ready, replace the body of `fetchRoute` with the fetch call sketched
 * at the bottom of this file and return the same `RouteResult` shape. Nothing else changes.
 */
import { API_BASE_URL } from "@/lib/roads";

/** A start or end point. `label` is what the field shows ("Kelowna", "Your location", "50.15000, -118.47000"). */
export type Endpoint = { lng: number; lat: number; label: string };

export type RouteLeg = {
  /** "road" = along a logging road; "connector" = off-road from a point to the nearest road (or back). */
  kind: "road" | "connector";
  name: string;
  /** ACTIVE / PENDING / RETIRED for roads; null for connectors. */
  status: string | null;
  length_m: number;
  /** Matches RoadProps.road_id when the leg is a real road (lets the UI open its details). */
  road_id?: string;
  coordinates: [number, number][];
};

export type RouteResult = {
  distance_m: number;
  /** Rough travel time: roads at ROAD_KMH, connectors on foot at FOOT_KMH. */
  duration_s: number;
  legs: RouteLeg[];
  /** [minLng, minLat, maxLng, maxLat] of the whole route, for zooming the map to it. */
  bbox: [number, number, number, number];
  /** True while this is sample data rather than a real route from the backend. */
  preview: boolean;
};

export const ROAD_KMH = 30;
export const FOOT_KMH = 4;
const MAX_DISTANCE_M = 250_000;

// ---------------------------------------------------------------- geometry helpers
const R = 6_371_000;
const rad = (d: number) => (d * Math.PI) / 180;

export function haversine(a: [number, number], b: [number, number]) {
  const dLat = rad(b[1] - a[1]);
  const dLng = rad(b[0] - a[0]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

const lineLength = (pts: [number, number][]) =>
  pts.reduce((sum, p, i) => (i ? sum + haversine(pts[i - 1], p) : 0), 0);

function bboxOf(pts: [number, number][]): RouteResult["bbox"] {
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** Total time for a set of legs at the speeds above. */
export function travelSeconds(legs: Pick<RouteLeg, "kind" | "length_m">[]) {
  return legs.reduce((s, l) => s + l.length_m / (((l.kind === "road" ? ROAD_KMH : FOOT_KMH) * 1000) / 3600), 0);
}

/** Small deterministic random generator so the same two points always give the same sample route. */
function seeded(seed: number) {
  let s = Math.floor(Math.abs(seed)) % 2147483647 || 1;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

const wait = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = window.setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      window.clearTimeout(t);
      reject(new DOMException("Aborted", "AbortError"));
    });
  });

// ---------------------------------------------------------------- sample route
const SAMPLE_STATUSES = ["ACTIVE", "ACTIVE", "RETIRED", "ACTIVE", "PENDING", "RETIRED"];

function sampleRoute(start: Endpoint, end: Endpoint): RouteResult {
  const rand = seeded(start.lng * 1e4 + start.lat * 1e5 + end.lng * 1e3 + end.lat * 1e6);
  const a: [number, number] = [start.lng, start.lat];
  const b: [number, number] = [end.lng, end.lat];

  // Work in a local flat frame (metres) so the wiggle looks the same at any latitude.
  const kx = 111_320 * Math.cos(rad((a[1] + b[1]) / 2));
  const ky = 110_540;
  const dx = (b[0] - a[0]) * kx;
  const dy = (b[1] - a[1]) * ky;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len; // unit normal to the straight line
  const ny = dx / len;
  const amp = len * (0.08 + rand() * 0.06);
  const p1 = rand() * 6.28;
  const p2 = rand() * 6.28;

  // Off-road connectors take the first and last few percent; roads wind through the middle.
  const t1 = 0.03 + rand() * 0.03;
  const t2 = 0.94 - rand() * 0.03;
  const N = 120;
  const at = (t: number): [number, number] => {
    const wiggle = Math.sin(Math.PI * t) * (0.6 * Math.sin(3 * Math.PI * t + p1) + 0.4 * Math.sin(9 * Math.PI * t + p2));
    const x = dx * t + nx * amp * wiggle;
    const y = dy * t + ny * amp * wiggle;
    return [a[0] + x / kx, a[1] + y / ky];
  };
  const road: [number, number][] = [];
  for (let i = 0; i <= N; i++) road.push(at(t1 + ((t2 - t1) * i) / N));

  // Split the road part into 3–5 legs.
  const count = 3 + Math.floor(rand() * 3);
  const cuts = [0, ...Array.from({ length: count - 1 }, (_, i) => Math.round(((i + 1) * N) / count + (rand() - 0.5) * (N / count) * 0.6)), N];
  const legs: RouteLeg[] = [];
  const first: [number, number][] = [a, road[0]];
  legs.push({ kind: "connector", name: "Off-road to the nearest road", status: null, length_m: lineLength(first), coordinates: first });
  for (let i = 0; i < count; i++) {
    const coords = road.slice(cuts[i], cuts[i + 1] + 1);
    legs.push({
      kind: "road",
      name: `Sample road ${i + 1}`,
      status: SAMPLE_STATUSES[(i + Math.floor(rand() * 6)) % SAMPLE_STATUSES.length],
      length_m: lineLength(coords),
      coordinates: coords,
    });
  }
  const last: [number, number][] = [road[road.length - 1], b];
  legs.push({ kind: "connector", name: "Off-road to your destination", status: null, length_m: lineLength(last), coordinates: last });

  const all = legs.flatMap((l) => l.coordinates);
  return {
    distance_m: legs.reduce((s, l) => s + l.length_m, 0),
    duration_s: travelSeconds(legs),
    legs,
    bbox: bboxOf(all),
    preview: true,
  };
}

// ---------------------------------------------------------------- public API
export async function fetchRoute(
  start: Endpoint,
  end: Endpoint,
  { signal }: { signal?: AbortSignal } = {},
): Promise<RouteResult> {
  if (haversine([start.lng, start.lat], [end.lng, end.lat]) < 30) {
    throw new Error("Start and end are the same place.");
  }
  if (haversine([start.lng, start.lat], [end.lng, end.lat]) > MAX_DISTANCE_M) {
    throw new Error("Those points are too far apart. Try points within 250 km.");
  }
  await wait(650, signal); // feels like a real request, and shows the loading state
  return sampleRoute(start, end);
}

/*
 * ---------------------------------------------------------------- swap in the real backend
 * Suggested contract (change freely, just map the response to RouteResult):
 *
 *   POST {API_BASE_URL}/route
 *   body:     { "start": { "lat": 50.15, "lon": -118.47 }, "end": { "lat": 50.2, "lon": -118.3 } }
 *   response: { "distance_m": 18450,
 *               "legs": [ { "kind": "connector" | "road", "object_id": 123, "name": "SEC 001001",
 *                           "status": "ACTIVE", "length_m": 7012,
 *                           "geometry": { "type": "LineString", "coordinates": [[lng, lat], ...] } } ] }
 *
 *   const res = await fetch(`${API_BASE_URL}/route`, {
 *     method: "POST",
 *     headers: { "Content-Type": "application/json" },
 *     body: JSON.stringify({ start: { lat: start.lat, lon: start.lng }, end: { lat: end.lat, lon: end.lng } }),
 *     signal,
 *   });
 *   if (!res.ok) throw new Error(res.status === 404 ? "No route between those points." : "Couldn’t reach the routing server.");
 *   const data = await res.json();
 *   const legs: RouteLeg[] = data.legs.map((l: any) => ({
 *     kind: l.kind, name: l.name ?? "Unnamed road", status: l.status ?? null, length_m: l.length_m,
 *     road_id: l.object_id != null ? String(l.object_id) : undefined, coordinates: l.geometry.coordinates,
 *   }));
 *   return { distance_m: data.distance_m, duration_s: travelSeconds(legs), legs,
 *            bbox: bboxOf(legs.flatMap((l) => l.coordinates)), preview: false };
 */
void API_BASE_URL; // used by the real implementation above
