export const MAPTILER_KEY = process.env.NEXT_PUBLIC_MAPTILER_KEY ?? "";

/**
 * The map modes. `ui` switches the whole interface light/dark to match.
 * `casing` is the thin outline under road lines so they stand out from the basemap.
 */
export const MAP_STYLES = {
  terrain: { label: "Terrain", id: "outdoor-v2", ui: "light", casing: "#FFFFFF" },
  light: { label: "Light", id: "streets-v2", ui: "light", casing: "#FFFFFF" },
  dark: { label: "Dark", id: "outdoor-v2-dark", ui: "dark", casing: "#0A0A0A" },
  satellite: { label: "Satellite", id: "hybrid", ui: "dark", casing: "#0A0A0A" },
} as const;

export type MapStyleKey = keyof typeof MAP_STYLES;

export function styleUrl(key: MapStyleKey) {
  return `https://api.maptiler.com/maps/${MAP_STYLES[key].id}/style.json?key=${MAPTILER_KEY}`;
}

/** A real map tile of Kelowna and the lake in this style, used as its preview in the style picker. */
export function previewUrl(key: MapStyleKey) {
  return `https://api.maptiler.com/maps/${MAP_STYLES[key].id}/256/11/344/695.png?key=${MAPTILER_KEY}`;
}

/** Road status colours, from the splash-screen palette. */
export const STATUS_COLORS: Record<string, string> = {
  ACTIVE: "#16A34A",
  PENDING: "#EAB308",
  RETIRED: "#EA580C",
};
export const OTHER_COLOR = "#A3A3A3";

export const STATUS_LABELS: Record<string, string> = {
  ACTIVE: "Active",
  PENDING: "Pending",
  RETIRED: "Retired",
};

/** Selected road + closest-road results. Blue so it never looks like a status colour. */
export const HIGHLIGHT = "#2563EB";
