import type { BBox } from "@/lib/geocoding";

/** Base URL of the backend, no trailing slash. Empty means road loading is disabled. */
export const API_BASE_URL = (process.env.NEXT_PUBLIC_API_BASE_URL ?? "").replace(/\/+$/, "");

export type RoadFilters = {
  minYear?: number;
  maxYear?: number;
  passabilityTier?: string;
  sourceLayer?: string;
  limit?: number;
};

export type RoadsCollection = { type: "FeatureCollection"; features: unknown[] };

/** GET /roads for a viewport. Rejects with an AbortError if `signal` aborts. */
export async function fetchRoads(bbox: BBox, signal: AbortSignal, filters: RoadFilters = {}): Promise<RoadsCollection> {
  const params = new URLSearchParams({
    min_lon: bbox[0].toFixed(5),
    min_lat: bbox[1].toFixed(5),
    max_lon: bbox[2].toFixed(5),
    max_lat: bbox[3].toFixed(5),
  });
  if (filters.minYear !== undefined) params.set("min_year", String(filters.minYear));
  if (filters.maxYear !== undefined) params.set("max_year", String(filters.maxYear));
  if (filters.passabilityTier) params.set("passability_tier", filters.passabilityTier);
  if (filters.sourceLayer) params.set("source_layer", filters.sourceLayer);
  if (filters.limit !== undefined) params.set("limit", String(filters.limit));

  const res = await fetch(`${API_BASE_URL}/roads?${params}`, { signal });
  if (!res.ok) throw new Error(`/roads failed (${res.status})`);
  return (await res.json()) as RoadsCollection;
}
