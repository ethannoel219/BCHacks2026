import { MAPTILER_KEY } from "@/lib/mapStyles";

export type BBox = [minLng: number, minLat: number, maxLng: number, maxLat: number];

/** British Columbia, roughly. Results outside this box are never returned. */
export const BC_BBOX: BBox = [-139.06, 48.3, -114.03, 60.0];

export type Place = {
  id: string;
  /** Short name, e.g. "Kelowna". */
  name: string;
  /** Full name with context, e.g. "Kelowna, Central Okanagan, British Columbia, Canada". */
  label: string;
  center: [lng: number, lat: number];
  bbox?: BBox;
};

type RawFeature = {
  id?: string;
  text?: string;
  place_name?: string;
  center?: number[];
  bbox?: number[];
  geometry?: { coordinates?: number[] };
};

function isLngLat(v: number[] | undefined): v is [number, number] {
  return !!v && v.length >= 2 && Number.isFinite(v[0]) && Number.isFinite(v[1]);
}

/**
 * Forward-geocode `query` with MapTiler, limited to BC and ranked toward `proximity` ([lng, lat]).
 * Pass an AbortSignal so a newer keystroke can cancel this request. Aborts reject with an AbortError.
 */
export async function searchPlaces(
  query: string,
  opts: { proximity?: [number, number] | null; signal?: AbortSignal; limit?: number } = {},
): Promise<Place[]> {
  const params = new URLSearchParams({
    key: MAPTILER_KEY,
    bbox: BC_BBOX.join(","),
    country: "ca",
    language: "en",
    autocomplete: "true",
    limit: String(opts.limit ?? 6),
  });
  if (opts.proximity) {
    params.set("proximity", `${opts.proximity[0].toFixed(4)},${opts.proximity[1].toFixed(4)}`);
  }

  const res = await fetch(
    `https://api.maptiler.com/geocoding/${encodeURIComponent(query)}.json?${params}`,
    { signal: opts.signal },
  );
  if (!res.ok) throw new Error(`Geocoding failed (${res.status})`);

  const data: { features?: RawFeature[] } = await res.json();
  const places: Place[] = [];
  for (const [i, f] of (data.features ?? []).entries()) {
    const center = isLngLat(f.center) ? f.center : isLngLat(f.geometry?.coordinates) ? f.geometry.coordinates : null;
    if (!center) continue;
    const name = f.text ?? f.place_name ?? query;
    places.push({
      id: f.id ?? `${i}-${center.join(",")}`,
      name,
      label: f.place_name ?? name,
      center: [center[0], center[1]],
      bbox: f.bbox && f.bbox.length === 4 && f.bbox.every(Number.isFinite) ? (f.bbox as BBox) : undefined,
    });
  }
  return places;
}
