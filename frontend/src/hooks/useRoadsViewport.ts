import { useEffect, useRef } from "react";
import type { ExpressionSpecification, GeoJSONSource, Map as MLMap } from "maplibre-gl";
import type { BBox } from "@/lib/geocoding";
import { API_BASE_URL, fetchRoads, type RoadFeature, type RoadsCollection } from "@/lib/roads";
import { HIGHLIGHT, OTHER_COLOR, STATUS_COLORS } from "@/lib/mapStyles";

export const ROADS_LAYER = "roads-line";
const DEBOUNCE_MS = 300;
/** Below this zoom the viewport covers too much of the province to be worth requesting. */
const MIN_ZOOM = 9;
const EMPTY: RoadsCollection = { type: "FeatureCollection", features: [] };

type GeoData = Parameters<GeoJSONSource["setData"]>[0];

const statusColor: ExpressionSpecification = [
  "match", ["get", "status"],
  "ACTIVE", STATUS_COLORS.ACTIVE,
  "PENDING", STATUS_COLORS.PENDING,
  "RETIRED", STATUS_COLORS.RETIRED,
  OTHER_COLOR,
];
const widthBy = (z9: number, z15: number): ExpressionSpecification =>
  ["interpolate", ["linear"], ["zoom"], 9, z9, 15, z15];
const ROUND = { "line-cap": "round", "line-join": "round" } as const;

type Options = {
  /** Which statuses to draw (ACTIVE / PENDING / RETIRED). */
  statuses: string[];
  /** Outline colour under the lines; white on light maps, near-black on dark. */
  casing: string;
  /** Closest-road results, drawn as a soft blue glow. */
  nearest: RoadFeature[];
  /** The road open in the details sheet, drawn solid blue. */
  selected: RoadFeature | null;
  onError?: (message: string) => void;
  /** Called after each load: the roads now on screen and whether some were left out. */
  onLoaded?: (roads: RoadFeature[], truncated: boolean) => void;
};

const collection = (features: RoadFeature[]): GeoData => ({ type: "FeatureCollection", features }) as GeoData;
const statusFilter = (statuses: string[]): ExpressionSpecification =>
  ["in", ["get", "status"], ["literal", statuses]];

/**
 * Keeps the "roads" layers in sync with POST /segments/search for whatever the map is showing.
 * - Fetches once the camera stops (moveend, debounced), so a flyTo/fitBounds produces one request for the final view.
 * - Newer requests abort older ones; identical viewports are skipped.
 * - Re-adds the layers after a basemap switch (setStyle wipes custom sources and layers).
 * - Status filters are applied on the map (no refetch needed).
 */
export function useRoadsViewport(map: MLMap | null, opts: Options) {
  const optsRef = useRef(opts);
  useEffect(() => {
    optsRef.current = opts;
  });

  // Load + draw roads.
  useEffect(() => {
    if (!map) return;
    if (!API_BASE_URL) {
      console.warn("NEXT_PUBLIC_API_BASE_URL is not set; logging roads will not load.");
      return;
    }

    let timer: number | undefined;
    let controller: AbortController | null = null;
    let inflightKey = "";
    let loadedKey = "";
    let data: RoadsCollection = EMPTY;
    let failing = false;

    const show = (next: RoadsCollection, truncated = false) => {
      data = next;
      map.getSource<GeoJSONSource>("roads")?.setData(next as GeoData);
      optsRef.current.onLoaded?.(next.features, truncated);
    };

    const ensureLayers = () => {
      if (map.getSource("roads")) return;
      const o = optsRef.current;
      map.addSource("roads", { type: "geojson", data: data as GeoData });
      map.addSource("nearest", { type: "geojson", data: collection(o.nearest) });
      map.addSource("selected", { type: "geojson", data: collection(o.selected ? [o.selected] : []) });

      const filter = statusFilter(o.statuses);
      map.addLayer({ id: "roads-casing", type: "line", source: "roads", layout: ROUND, filter,
        paint: { "line-color": o.casing, "line-opacity": 0.9, "line-width": widthBy(2.5, 7) } });
      map.addLayer({ id: ROADS_LAYER, type: "line", source: "roads", layout: ROUND, filter,
        paint: { "line-color": statusColor, "line-width": widthBy(1.2, 3.8) } });
      map.addLayer({ id: "nearest-line", type: "line", source: "nearest", layout: ROUND,
        paint: { "line-color": HIGHLIGHT, "line-opacity": 0.35, "line-width": widthBy(7, 13) } });
      map.addLayer({ id: "selected-casing", type: "line", source: "selected", layout: ROUND,
        paint: { "line-color": o.casing, "line-width": widthBy(7, 11) } });
      map.addLayer({ id: "selected-line", type: "line", source: "selected", layout: ROUND,
        paint: { "line-color": HIGHLIGHT, "line-width": widthBy(4, 6) } });
    };

    const load = async () => {
      if (map.getZoom() < MIN_ZOOM) {
        controller?.abort();
        inflightKey = "";
        loadedKey = "";
        show(EMPTY, true);
        return;
      }
      const b = map.getBounds();
      const bbox: BBox = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()];
      const key = bbox.map((n) => n.toFixed(4)).join(",");
      if (key === loadedKey || key === inflightKey) return;

      controller?.abort();
      const ctrl = new AbortController();
      controller = ctrl;
      inflightKey = key;
      try {
        const roads = await fetchRoads(bbox, ctrl.signal);
        if (ctrl.signal.aborted) return;
        loadedKey = key;
        failing = false;
        show(roads, roads.truncated);
      } catch (err) {
        if (ctrl.signal.aborted || (err instanceof DOMException && err.name === "AbortError")) return;
        if (!failing) optsRef.current.onError?.("Couldn’t load logging roads");
        failing = true;
      } finally {
        if (controller === ctrl) inflightKey = "";
      }
    };

    const schedule = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(load, DEBOUNCE_MS);
    };

    // Fires for the first style and again after every setStyle().
    const onStyleLoad = () => {
      ensureLayers();
      schedule();
    };

    map.on("style.load", onStyleLoad);
    map.on("moveend", schedule);
    if (map.isStyleLoaded()) onStyleLoad();

    return () => {
      window.clearTimeout(timer);
      controller?.abort();
      map.off("style.load", onStyleLoad);
      map.off("moveend", schedule);
    };
  }, [map]);

  // Status filter changes: just re-filter what's already on the map.
  const statusKey = opts.statuses.join(",");
  useEffect(() => {
    if (!map?.getLayer(ROADS_LAYER)) return;
    const filter = statusFilter(optsRef.current.statuses);
    map.setFilter(ROADS_LAYER, filter);
    map.setFilter("roads-casing", filter);
  }, [map, statusKey]);

  // Highlights.
  useEffect(() => {
    map?.getSource<GeoJSONSource>("nearest")?.setData(collection(opts.nearest));
    map?.getSource<GeoJSONSource>("selected")?.setData(collection(opts.selected ? [opts.selected] : []));
  }, [map, opts.nearest, opts.selected]);
}
