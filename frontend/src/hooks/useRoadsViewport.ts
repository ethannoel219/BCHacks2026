import { useEffect, useRef } from "react";
import type { GeoJSONSource, Map as MLMap } from "maplibre-gl";
import type { BBox } from "@/lib/geocoding";
import { API_BASE_URL, fetchRoads, type RoadsCollection } from "@/lib/roads";

const SOURCE_ID = "roads";
const LAYER_ID = "roads-line";
const DEBOUNCE_MS = 300;
/** Below this zoom the viewport covers too much of the province to be worth requesting. */
const MIN_ZOOM = 8;
const EMPTY: RoadsCollection = { type: "FeatureCollection", features: [] };

/**
 * Keeps a "roads" layer in sync with GET /roads for whatever the map is showing.
 * - Fetches once the camera stops (moveend, debounced), so a flyTo/fitBounds produces one request for the final view.
 * - Newer requests abort older ones; identical viewports are skipped.
 * - Re-adds the layer after a basemap switch (setStyle wipes custom sources and layers).
 */
export function useRoadsViewport(map: MLMap | null, onError?: (message: string) => void) {
  const onErrorRef = useRef(onError);
  useEffect(() => {
    onErrorRef.current = onError;
  });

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

    const show = (next: RoadsCollection) => {
      data = next;
      map.getSource<GeoJSONSource>(SOURCE_ID)?.setData(next as Parameters<GeoJSONSource["setData"]>[0]);
    };

    const ensureLayer = () => {
      if (!map.getSource(SOURCE_ID)) {
        map.addSource(SOURCE_ID, { type: "geojson", data: data as Parameters<GeoJSONSource["setData"]>[0] });
      }
      if (!map.getLayer(LAYER_ID)) {
        map.addLayer({
          id: LAYER_ID,
          type: "line",
          source: SOURCE_ID,
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": "#F97316",
            "line-opacity": 0.9,
            "line-width": ["interpolate", ["linear"], ["zoom"], 8, 0.8, 14, 2.5],
          },
        });
      }
    };

    const load = async () => {
      if (map.getZoom() < MIN_ZOOM) {
        controller?.abort();
        inflightKey = "";
        loadedKey = "";
        show(EMPTY);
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
        show(roads);
      } catch (err) {
        if (ctrl.signal.aborted || (err instanceof DOMException && err.name === "AbortError")) return;
        if (!failing) onErrorRef.current?.("Couldn’t load logging roads");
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
      ensureLayer();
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
}
