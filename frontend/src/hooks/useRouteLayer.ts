import { useEffect, useRef } from "react";
import type { ExpressionSpecification, GeoJSONSource, Map as MLMap } from "maplibre-gl";
import { HIGHLIGHT } from "@/lib/mapStyles";
import type { RouteResult } from "@/lib/routing";

type GeoData = Parameters<GeoJSONSource["setData"]>[0];
const EMPTY = { type: "FeatureCollection", features: [] } as GeoData;
const ROUND = { "line-cap": "round", "line-join": "round" } as const;
const IS_ROAD: ExpressionSpecification = ["==", ["get", "kind"], "road"];
const IS_CONNECTOR: ExpressionSpecification = ["==", ["get", "kind"], "connector"];
const width = (z8: number, z15: number): ExpressionSpecification => ["interpolate", ["linear"], ["zoom"], 8, z8, 15, z15];

function toCollection(route: RouteResult | null): GeoData {
  if (!route) return EMPTY;
  return {
    type: "FeatureCollection",
    features: route.legs.map((leg, i) => ({
      type: "Feature",
      id: i,
      properties: { kind: leg.kind },
      geometry: { type: "LineString", coordinates: leg.coordinates },
    })),
  } as GeoData;
}

/**
 * Draws the route: road legs as a solid blue line with a casing, off-road connectors dashed.
 * Re-adds its layers after a basemap switch (setStyle wipes custom sources and layers).
 * Call it after useRoadsViewport so the route sits on top of the road lines.
 */
export function useRouteLayer(map: MLMap | null, route: RouteResult | null, casing: string) {
  const data = useRef<GeoData>(EMPTY);
  const casingRef = useRef(casing);

  useEffect(() => {
    casingRef.current = casing;
    if (map?.getLayer("route-casing")) map.setPaintProperty("route-casing", "line-color", casing);
  }, [map, casing]);

  useEffect(() => {
    data.current = toCollection(route);
    map?.getSource<GeoJSONSource>("route")?.setData(data.current);
  }, [map, route]);

  useEffect(() => {
    if (!map) return;
    const ensure = () => {
      if (map.getSource("route")) return;
      map.addSource("route", { type: "geojson", data: data.current });
      map.addLayer({
        id: "route-casing", type: "line", source: "route", layout: ROUND,
        filter: IS_ROAD,
        paint: { "line-color": casingRef.current, "line-width": width(6, 12) },
      });
      map.addLayer({
        id: "route-line", type: "line", source: "route", layout: ROUND,
        filter: IS_ROAD,
        paint: { "line-color": HIGHLIGHT, "line-width": width(3.5, 7) },
      });
      map.addLayer({
        id: "route-connector", type: "line", source: "route", layout: { "line-cap": "butt", "line-join": "round" },
        filter: IS_CONNECTOR,
        paint: { "line-color": HIGHLIGHT, "line-width": 3, "line-dasharray": [1.2, 1.4] },
      });
    };
    map.on("style.load", ensure);
    if (map.isStyleLoaded()) ensure();
    return () => {
      map.off("style.load", ensure);
    };
  }, [map]);
}
