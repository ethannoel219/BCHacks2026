import { useEffect, useRef } from "react";
import type { ExpressionSpecification, GeoJSONSource, Map as MLMap } from "maplibre-gl";
import type { BBox } from "@/lib/geocoding";
import { API_BASE_URL, fetchRoads, type RoadFeature, type RoadsCollection } from "@/lib/roads";
import { HIGHLIGHT, OTHER_COLOR, STATUS_COLORS } from "@/lib/mapStyles";

/** Layers you can tap. */
export const ROAD_LAYERS = ["roads-line"];
const DEBOUNCE_MS = 300;
/** Roads load from this zoom in; further out the view holds too many to draw smoothly. */
export const ROADS_MIN_ZOOM = 10;
const EMPTY: RoadsCollection = { type: "FeatureCollection", features: [] };

type GeoData = Parameters<GeoJSONSource["setData"]>[0];

const statusColor: ExpressionSpecification = [
  "match", ["get", "status"],
  "ACTIVE", STATUS_COLORS.ACTIVE,
  "PENDING", STATUS_COLORS.PENDING,
  "RETIRED", STATUS_COLORS.RETIRED,
  OTHER_COLOR,
];
const widthBy = (z10: number, z15: number): ExpressionSpecification =>
  ["interpolate", ["linear"], ["zoom"], 10, z10, 15, z15];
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
  /** Called after each load with the roads in view. `zoomedOut` means none were requested. */
  onLoaded?: (roads: RoadFeature[], state: { truncated: boolean; zoomedOut: boolean }) => void;
};

const collection = (features: RoadFeature[]): GeoData => ({ type: "FeatureCollection", features }) as GeoData;
const statusFilter = (statuses: string[]): ExpressionSpecification =>
  ["in", ["get", "status"], ["literal", statuses]];

/**
 * Keeps the road layers in sync with POST /segments/search for the current view, once zoomed in
 * past ROADS_MIN_ZOOM. Fetches when the camera stops (debounced); newer requests abort older ones.
 * Re-adds the layers after a basemap switch (setStyle wipes custom sources and layers).
 */
export function useRoadsViewport(map: MLMap | null, opts: Options) {
  const optsRef = useRef(opts);
  useEffect(() => {
    optsRef.current = opts;
  });

  useEffect(() => {
    if (!map) return;
    if (!API_BASE_URL) {
      optsRef.current.onError?.("Road data isn't connected yet");
      return;
    }

    let timer: number | undefined;
    let controller: AbortController | null = null;
    let inflightKey = "";
    let loadedKey = "";
    let data: RoadsCollection = EMPTY;
    let failing = false;

    const show = (next: RoadsCollection, state: { truncated: boolean; zoomedOut: boolean }) => {
      data = next;
      map.getSource<GeoJSONSource>("roads")?.setData(next as GeoData);
      optsRef.current.onLoaded?.(next.features, state);
    };

    const ensureLayers = () => {
      if (map.getSource("roads")) return;
      const o = optsRef.current;
      map.addSource("roads", { type: "geojson", data: data as GeoData });
      map.addSource("nearest", { type: "geojson", data: collection(o.nearest) });
      map.addSource("selected", { type: "geojson", data: collection(o.selected ? [o.selected] : []) });

      const filter = statusFilter(o.statuses);
      map.addLayer({ id: "roads-casing", type: "line", source: "roads", layout: ROUND, filter,
        paint: { "line-color": o.casing, "line-opacity": 0.9, "line-width": widthBy(3, 7) } });
      map.addLayer({ id: "roads-line", type: "line", source: "roads", layout: ROUND, filter,
        paint: { "line-color": statusColor, "line-width": widthBy(1.5, 3.8) } });
      map.addLayer({ id: "nearest-line", type: "line", source: "nearest", layout: ROUND,
        paint: { "line-color": HIGHLIGHT, "line-opacity": 0.35, "line-width": widthBy(7, 13) } });
      map.addLayer({ id: "selected-casing", type: "line", source: "selected", layout: ROUND,
        paint: { "line-color": o.casing, "line-width": widthBy(7, 11) } });
      map.addLayer({ id: "selected-line", type: "line", source: "selected", layout: ROUND,
        paint: { "line-color": HIGHLIGHT, "line-width": widthBy(4, 6) } });
    };

    const load = async () => {
      // Until the map has a size its bounds are a single point; the resize listener retries.
      const el = map.getContainer();
      if (!el.clientWidth || !el.clientHeight) return;
      if (map.getZoom() < ROADS_MIN_ZOOM) {
        controller?.abort();
        inflightKey = "";
        loadedKey = "";
        show(EMPTY, { truncated: false, zoomedOut: true });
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
        show(roads, { truncated: roads.truncated, zoomedOut: false });
      } catch (err) {
        if (ctrl.signal.aborted || (err instanceof DOMException && err.name === "AbortError")) return;
        if (!failing) optsRef.current.onError?.("Couldn’t reach the road server");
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
    map.on("resize", schedule);
    if (map.isStyleLoaded()) onStyleLoad();

    return () => {
      window.clearTimeout(timer);
      controller?.abort();
      map.off("style.load", onStyleLoad);
      map.off("moveend", schedule);
      map.off("resize", schedule);
    };
  }, [map]);

  // Status filter changes: just re-filter what's already on the map.
  const statusKey = opts.statuses.join(",");
  useEffect(() => {
    if (!map?.getLayer("roads-line")) return;
    const filter = statusFilter(optsRef.current.statuses);
    map.setFilter("roads-line", filter);
    map.setFilter("roads-casing", filter);
  }, [map, statusKey]);

  // Highlights.
  useEffect(() => {
    map?.getSource<GeoJSONSource>("nearest")?.setData(collection(opts.nearest));
    map?.getSource<GeoJSONSource>("selected")?.setData(collection(opts.selected ? [opts.selected] : []));
  }, [map, opts.nearest, opts.selected]);
}
