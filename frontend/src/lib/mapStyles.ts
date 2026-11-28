export const MAPTILER_KEY = process.env.NEXT_PUBLIC_MAPTILER_KEY ?? "";

export const MAP_STYLES = {
  light: { label: "Light", id: "streets-v2" },
  dark: { label: "Dark", id: "streets-v2-dark" },
  satellite: { label: "Satellite", id: "hybrid" },
  topo: { label: "Topo", id: "topo-v2" },
} as const;

export type MapStyleKey = keyof typeof MAP_STYLES;

export function styleUrl(key: MapStyleKey) {
  return `https://api.maptiler.com/maps/${MAP_STYLES[key].id}/style.json?key=${MAPTILER_KEY}`;
}
