import type { BBox } from "@/lib/geocoding";

/** Base URL of the backend, no trailing slash. Empty means road loading is disabled. */
export const API_BASE_URL = (process.env.NEXT_PUBLIC_API_BASE_URL ?? "").replace(/\/+$/, "");

export type RoadStatus = "ACTIVE" | "PENDING" | "RETIRED";

/** Quality grade from the backend — an estimate from permit data, not a field survey. */
export type RoadQuality = {
  score: number;
  grade: string;
  permit_score?: number;
  permit_grade?: string;
  review_avg?: number | null;
  review_count?: number;
  confidence: string;
  summary: string;
  reasons: { points: number; label: string }[];
  note: string;
};

/** What the frontend works with. Built from the backend's raw column names in `toRoad`. */
export type RoadProps = {
  road_id: string;
  object_id: number;
  forest_file_id: string | null;
  road_section_id: string | null;
  name: string | null;
  status: RoadStatus | string | null;
  file_type: string | null;
  client_name: string | null;
  location: string | null;
  district: string | null;
  length_m: number | null;
  award_date: string | null;
  expiry_date: string | null;
  retirement_date: string | null;
  distance_m?: number;
  quality?: RoadQuality | null;
};

type Geometry = { type: "LineString" | "MultiLineString"; coordinates: number[][] | number[][][] };
export type RoadFeature = { type: "Feature"; id: number; geometry: Geometry; properties: RoadProps };
export type RoadsCollection = { type: "FeatureCollection"; features: RoadFeature[] };

/** One row from POST /segments/search (column names as stored in the road_segments table). */
type SegmentRow = {
  OBJECTID: number;
  FFID?: string | null;
  RD_SECT_ID?: string | null;
  RD_SCT_LEN?: number | string | null;
  RD_SECT_NM?: string | null;
  LIFE_ST_CD?: string | null;
  FIL_TP_DSC?: string | null;
  CLIENT_NM?: string | null;
  LOCATION?: string | null;
  GEO_DST_NM?: string | null;
  FTRLNGTH?: number | string | null;
  AWARD_DATE?: number | string | null;
  EXPIRY_DT?: number | string | null;
  RETIRE_DT?: number | string | null;
  distance_m?: number;
  quality?: RoadQuality | null;
  geometry?: Geometry | null;
};
type SearchResponse = { total: number; count: number; limit: number; offset: number; results: SegmentRow[] };

const num = (v: unknown) => (v == null || v === "" ? null : Number(v));

/** The table stores dates as numbers like 19950501 or 20130227142912. Turn them into "1995-05-01". */
function toDate(v: unknown): string | null {
  const digits = v == null ? "" : String(v).replace(/\D/g, "");
  if (digits.length < 8) return null;
  return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`;
}

function toRoad(row: SegmentRow): RoadFeature | null {
  if (!row.geometry) return null;
  // FTRLNGTH is metres; RD_SCT_LEN is kilometres and is sometimes 0, so prefer FTRLNGTH.
  const metres = num(row.FTRLNGTH) ?? (num(row.RD_SCT_LEN) != null ? num(row.RD_SCT_LEN)! * 1000 : null);
  return {
    type: "Feature",
    id: row.OBJECTID,
    geometry: row.geometry,
    properties: {
      road_id: String(row.OBJECTID),
      object_id: row.OBJECTID,
      forest_file_id: row.FFID ?? null,
      road_section_id: row.RD_SECT_ID ?? null,
      name: row.RD_SECT_NM?.trim() || null,
      status: row.LIFE_ST_CD ?? null,
      file_type: row.FIL_TP_DSC ?? null,
      client_name: row.CLIENT_NM ?? null,
      location: row.LOCATION ?? null,
      district: row.GEO_DST_NM ?? null,
      length_m: metres != null && metres > 0 ? Math.round(metres) : null,
      award_date: toDate(row.AWARD_DATE),
      expiry_date: toDate(row.EXPIRY_DT),
      retirement_date: toDate(row.RETIRE_DT),
      quality: row.quality ?? null,
      ...(row.distance_m != null ? { distance_m: Math.round(row.distance_m) } : {}),
    },
  };
}

/** Thrown when NEXT_PUBLIC_API_BASE_URL isn't set, so the UI can say so instead of "no roads". */
export class RoadsNotConfiguredError extends Error {
  constructor() {
    super("NEXT_PUBLIC_API_BASE_URL is not set");
  }
}

async function searchSegments(body: Record<string, unknown>, signal?: AbortSignal): Promise<SearchResponse> {
  if (!API_BASE_URL) throw new RoadsNotConfiguredError();
  const res = await fetch(`${API_BASE_URL}/segments/search`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ include_geometry: true, ...body }),
    signal,
  });
  if (!res.ok) throw new Error(`/segments/search failed (${res.status})`);
  return (await res.json()) as SearchResponse;
}

const collect = (rows: SegmentRow[]): RoadFeature[] =>
  rows.map(toRoad).filter((f): f is RoadFeature => f !== null);

const PAGE = 1000; // backend maximum per request
/** Caps how many roads one view draws; more than this makes the map stutter on phones. */
const MAX_PAGES = 2;

/**
 * Roads inside a map viewport. Fetches extra pages in parallel when there are more than
 * one page's worth, up to MAX_PAGES. `truncated` is true when some roads were left out.
 */
export async function fetchRoads(
  bbox: BBox,
  signal: AbortSignal,
): Promise<RoadsCollection & { truncated: boolean }> {
  // The backend rejects a box whose min isn't smaller than its max (a map with no size gives one).
  const box = {
    min_lon: Math.max(-180, bbox[0]), min_lat: Math.max(-90, bbox[1]),
    max_lon: Math.min(180, bbox[2]), max_lat: Math.min(90, bbox[3]),
  };
  if (!(box.min_lon < box.max_lon && box.min_lat < box.max_lat)) {
    return { type: "FeatureCollection", features: [], truncated: false };
  }
  const first = await searchSegments({ bbox: box, limit: PAGE }, signal);
  const pages = Math.min(Math.ceil(first.total / PAGE), MAX_PAGES);
  const rest = await Promise.all(
    Array.from({ length: pages - 1 }, (_, i) =>
      searchSegments({ bbox: box, limit: PAGE, offset: (i + 1) * PAGE }, signal),
    ),
  );
  const rows = [first, ...rest].flatMap((r) => r.results);
  return { type: "FeatureCollection", features: collect(rows), truncated: first.total > rows.length };
}

/** Road features for a known set of OBJECTIDs, e.g. the segments a route used. Order is not preserved. */
export async function fetchRoadsByIds(ids: number[], signal?: AbortSignal): Promise<RoadFeature[]> {
  if (!ids.length) return [];
  const res = await searchSegments({ object_ids: ids, limit: ids.length }, signal);
  return collect(res.results);
}

/**
 * Closest roads to a point, nearest first, each with `distance_m`.
 * Searches 10 km first, then widens to 50 km if nothing is that close.
 * Status filtering happens here because the backend doesn't filter by status (yet).
 */
export async function fetchNearestRoads(
  lon: number,
  lat: number,
  { limit = 5, statuses }: { limit?: number; statuses?: string[] } = {},
): Promise<RoadFeature[]> {
  for (const radius_m of [10_000, 50_000]) {
    const res = await searchSegments({ near: { lon, lat, radius_m }, limit: 50 });
    const roads = collect(res.results).filter((f) => !statuses || statuses.includes(String(f.properties.status)));
    if (roads.length) return roads.slice(0, limit);
  }
  return [];
}
