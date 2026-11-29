"use client";

import { useEffect, useRef, useState } from "react";
import type { Map as MLMap, Marker, LngLatLike, LngLatBoundsLike } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import {
  MAP_STYLES, MAPTILER_KEY, OTHER_COLOR, STATUS_COLORS, STATUS_LABELS, styleUrl, type MapStyleKey,
} from "@/lib/mapStyles";
import type { Place } from "@/lib/geocoding";
import { fetchNearestRoads, type RoadFeature } from "@/lib/roads";
import { ROADS_LAYER, useRoadsViewport } from "@/hooks/useRoadsViewport";
import PlaceSearch, { COORDS_PLACE_ID } from "@/components/PlaceSearch";
import RoadDetails from "@/components/RoadDetails";
import { Icon, fmtDistance } from "@/components/ui";

type Pin = { lng: number; lat: number };

const KELOWNA: LngLatLike = [-119.475, 49.885];
const HOLD_MS = 500;
const MOVE_TOLERANCE_PX = 8;
const ALL_STATUSES = ["ACTIVE", "PENDING", "RETIRED"];

/** Every [lng, lat] in a road (LineString or MultiLineString). */
function coordsOf(f: RoadFeature): number[][] {
  const c = f.geometry.coordinates;
  return f.geometry.type === "MultiLineString" ? (c as number[][][]).flat() : (c as number[][]);
}

function boundsOf(features: RoadFeature[], pin?: Pin | null): LngLatBoundsLike {
  const pts = features.flatMap(coordsOf);
  if (pin) pts.push([pin.lng, pin.lat]);
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

export default function RouteMap() {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MLMap | null>(null);
  const markerRef = useRef<Marker | null>(null);
  const searchMarkerRef = useRef<Marker | null>(null);
  const placePinRef = useRef<(lng: number, lat: number) => void>(() => {});
  const [map, setMap] = useState<MLMap | null>(null);
  const [styleKey, setStyleKey] = useState<MapStyleKey>("terrain");
  const [layersOpen, setLayersOpen] = useState(false);
  const [pin, setPin] = useState<Pin | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const [statuses, setStatuses] = useState<string[]>(ALL_STATUSES);
  const [visibleRoads, setVisibleRoads] = useState<RoadFeature[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [nearest, setNearest] = useState<RoadFeature[]>([]);
  const [finding, setFinding] = useState(false);
  const [selected, setSelected] = useState<RoadFeature | null>(null);
  const [sheetOpen, setSheetOpen] = useState(true);

  // Latest values for map event handlers created once in the setup effect.
  const live = useRef({ visibleRoads, statuses });
  useEffect(() => {
    live.current = { visibleRoads, statuses };
  });

  function flash(msg: string) {
    setToast(msg);
    window.setTimeout(() => setToast((t) => (t === msg ? null : t)), 1800);
  }

  const theme = MAP_STYLES[styleKey];
  useRoadsViewport(map, {
    statuses,
    casing: theme.casing,
    nearest,
    selected,
    onError: flash,
    onLoaded: (roads, cut) => {
      setVisibleRoads(roads);
      setTruncated(cut);
    },
  });

  // Whole UI follows the map: light panels on Terrain/Light, dark on Dark.
  useEffect(() => {
    document.documentElement.dataset.theme = theme.ui;
    document.querySelector('meta[name="theme-color"]')
      ?.setAttribute("content", theme.ui === "dark" ? "#1F1F1F" : "#FFFFFF");
  }, [theme.ui]);

  /** Zoom so `bounds` sits in the part of the map not covered by the search bar and sheet. */
  function fitVisible(bounds: LngLatBoundsLike, maxZoom = 14) {
    const h = containerRef.current?.clientHeight ?? 800;
    mapRef.current?.fitBounds(bounds, {
      padding: { top: 150, right: 56, bottom: Math.round(h * 0.45), left: 40 },
      maxZoom,
      duration: 900,
    });
  }

  async function findNearest(p: Pin) {
    setSelected(null);
    setNearest([]);
    setSheetOpen(true);
    setFinding(true);
    try {
      const roads = await fetchNearestRoads(p.lng, p.lat, { limit: 5, statuses: live.current.statuses });
      setNearest(roads);
      if (roads.length) fitVisible(boundsOf(roads, p));
    } catch {
      flash("Couldn’t search for roads");
    } finally {
      setFinding(false);
    }
  }

  function clearPin() {
    markerRef.current?.remove();
    markerRef.current = null;
    setPin(null);
    setNearest([]);
    setSelected(null);
  }

  useEffect(() => {
    if (!MAPTILER_KEY || !containerRef.current) return;
    let cancelled = false;
    let map: MLMap | null = null;

    (async () => {
      const maplibregl = await import("maplibre-gl");
      if (cancelled || !containerRef.current) return;
      // The bundler can't serve MapLibre's worker from node_modules; postinstall copies it into public/.
      maplibregl.setWorkerUrl("/maplibre/maplibre-gl-worker.mjs");

      const m = new maplibregl.Map({
        container: containerRef.current,
        style: styleUrl("terrain"),
        center: KELOWNA,
        zoom: 12,
        attributionControl: { compact: true },
        dragRotate: false,
      });
      m.touchZoomRotate.disableRotation();
      map = m;
      mapRef.current = m;
      setMap(m);

      let justDropped = false;
      const placePin = (lng: number, lat: number) => {
        let marker = markerRef.current;
        if (!marker) {
          const el = document.createElement("div");
          el.className = "pin";
          el.innerHTML = '<span class="pin-head"></span><span class="pin-stem"></span><span class="pin-shadow"></span>';
          el.addEventListener("click", (ev) => {
            ev.stopPropagation();
            setSelected(null);
            setSheetOpen(true);
          });
          marker = new maplibregl.Marker({ element: el, anchor: "bottom" });
          markerRef.current = marker;
        }
        marker.setLngLat([lng, lat]).addTo(m);
        const el = marker.getElement();
        el.classList.remove("drop");
        void el.offsetWidth;
        el.classList.add("drop");
        navigator.vibrate?.(30);
        justDropped = true;
        const p = { lng, lat };
        setPin(p);
        void findNearest(p);
      };
      placePinRef.current = placePin;

      // Press and hold to drop a pin; any pan, zoom, or second finger cancels it.
      let holdTimer: number | undefined;
      let startX = 0;
      let startY = 0;
      const cancelHold = () => window.clearTimeout(holdTimer);
      const startHold = (x: number, y: number, lng: number, lat: number) => {
        cancelHold();
        startX = x;
        startY = y;
        holdTimer = window.setTimeout(() => placePin(lng, lat), HOLD_MS);
      };
      const moveHold = (x: number, y: number) => {
        if (Math.hypot(x - startX, y - startY) > MOVE_TOLERANCE_PX) cancelHold();
      };

      m.on("mousedown", (e) => {
        if (e.originalEvent.button === 0) startHold(e.point.x, e.point.y, e.lngLat.lng, e.lngLat.lat);
      });
      m.on("mousemove", (e) => moveHold(e.point.x, e.point.y));
      m.on("touchstart", (e) => {
        if (e.originalEvent.touches.length === 1) startHold(e.point.x, e.point.y, e.lngLat.lng, e.lngLat.lat);
        else cancelHold();
      });
      m.on("touchmove", (e) => moveHold(e.point.x, e.point.y));
      for (const ev of ["mouseup", "touchend", "touchcancel", "zoomstart", "rotatestart", "pitchstart"] as const) {
        m.on(ev, cancelHold);
      }

      // Tap a road to open its details. (Skipped right after a hold, which ends in a click too.)
      m.on("click", (e) => {
        setLayersOpen(false);
        if (justDropped) {
          justDropped = false;
          return;
        }
        if (!m.getLayer(ROADS_LAYER)) return;
        const r = 12; // generous hit box so thin lines are easy to tap
        const hit = m.queryRenderedFeatures(
          [[e.point.x - r, e.point.y - r], [e.point.x + r, e.point.y + r]],
          { layers: [ROADS_LAYER] },
        )[0];
        if (!hit) return;
        // Map hits are clipped tile copies; use the full road we loaded.
        const id = hit.properties?.road_id;
        const full = live.current.visibleRoads.find((f) => f.properties.road_id === id);
        if (full) {
          setSelected(full);
          setSheetOpen(true);
        }
      });
      m.on("mouseenter", ROADS_LAYER, () => { m.getCanvas().style.cursor = "pointer"; });
      m.on("mouseleave", ROADS_LAYER, () => { m.getCanvas().style.cursor = ""; });
    })();

    return () => {
      cancelled = true;
      markerRef.current = null;
      searchMarkerRef.current = null;
      map?.remove();
      mapRef.current = null;
    };
    // findNearest only uses refs and state setters, so the map is set up once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function changeStyle(key: MapStyleKey) {
    setLayersOpen(false);
    if (key === styleKey) return;
    setStyleKey(key);
    // diff:false forces a full reload so "style.load" fires and the road layers are re-added.
    mapRef.current?.setStyle(styleUrl(key), { diff: false });
  }

  function getProximity(): [number, number] | null {
    const c = mapRef.current?.getCenter();
    return c ? [c.lng, c.lat] : null;
  }

  async function goToPlace(place: Place) {
    if (place.id === COORDS_PLACE_ID) {
      clearSearchMarker();
      placePinRef.current(place.center[0], place.center[1]);
      return;
    }
    const { Marker } = await import("maplibre-gl");
    const map = mapRef.current;
    if (!map) return;

    let marker = searchMarkerRef.current;
    if (!marker) {
      const el = document.createElement("div");
      el.className = "search-dot";
      marker = new Marker({ element: el });
      searchMarkerRef.current = marker;
    }
    marker.setLngLat(place.center).addTo(map);

    // Leave room for the top bar + search field above and the pin sheet below.
    if (place.bbox) {
      map.fitBounds(place.bbox, { padding: { top: 150, right: 40, bottom: 80, left: 40 }, maxZoom: 14, duration: 1200 });
    } else {
      map.flyTo({ center: place.center, zoom: 12, duration: 1200 });
    }
  }

  function clearSearchMarker() {
    searchMarkerRef.current?.remove();
    searchMarkerRef.current = null;
  }

  /** Drop the pin where you are and find the closest roads. */
  function locate() {
    if (!navigator.geolocation) {
      flash("Location isn't available on this device");
      return;
    }
    flash("Finding your location…");
    navigator.geolocation.getCurrentPosition(
      (pos) => placePinRef.current(pos.coords.longitude, pos.coords.latitude),
      () => flash("Couldn't get your location"),
      { enableHighAccuracy: true, timeout: 15000 },
    );
  }

  function toggleStatus(s: string) {
    setStatuses((cur) => (cur.includes(s) ? cur.filter((x) => x !== s) : [...cur, s]));
  }

  function selectFromList(f: RoadFeature) {
    setSelected(f);
    setSheetOpen(true);
    fitVisible(boundsOf([f]), 15);
  }

  const showSheet = Boolean(pin || selected);

  return (
    <>
      {MAPTILER_KEY ? (
        <div ref={containerRef} className="map" />
      ) : (
        <div className="map map-missing">
          Map key missing. Add NEXT_PUBLIC_MAPTILER_KEY to frontend/.env.local and restart the dev server.
        </div>
      )}

      <header className="topbar">
        <div className="brand">
          <svg id="brand-mark" width="21" height="21" viewBox="0 0 56 56" aria-hidden="true">
            <g fill="none" strokeWidth="5" strokeLinecap="round">
              <path d="M31.82 6.33 A22 22 0 0 1 49.67 24.18" stroke="#22C55E" />
              <path d="M49.67 31.82 A22 22 0 0 1 31.82 49.67" stroke="#FACC15" />
              <path d="M24.18 49.67 A22 22 0 0 1 6.33 31.82" stroke="#F97316" />
              <path d="M6.33 24.18 A22 22 0 0 1 24.18 6.33" stroke="#DC2626" />
            </g>
            <g transform="rotate(45 28 28)">
              <path d="M28 12 L33 28 L23 28 Z" fill="var(--ink)" />
              <path d="M28 44 L33 28 L23 28 Z" fill="#8F8F8F" />
            </g>
          </svg>
          Rerouted
        </div>
      </header>

      <PlaceSearch getProximity={getProximity} onSelect={goToPlace} onClear={clearSearchMarker} />

      <div className="chips" role="group" aria-label="Show roads">
        {ALL_STATUSES.map((s) => (
          <button
            key={s}
            type="button"
            className={`chip ${statuses.includes(s) ? "on" : ""}`}
            aria-pressed={statuses.includes(s)}
            onClick={() => toggleStatus(s)}
          >
            <span className="dot" style={{ background: STATUS_COLORS[s] }} />
            {STATUS_LABELS[s]}
          </button>
        ))}
        {truncated && <span className="hint">Zoom in for all roads</span>}
      </div>

      <div className="controls">
        <div className="ctl-group">
          <button
            className={`ctl ${layersOpen ? "on" : ""}`} type="button" aria-label="Map style"
            aria-expanded={layersOpen} onClick={() => setLayersOpen((v) => !v)}
          >
            <Icon name="layers" size={16} />
          </button>
        </div>
        <div className="ctl-group">
          <button className="ctl" type="button" aria-label="Zoom in" onClick={() => mapRef.current?.zoomIn()}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M12 5v14M5 12h14" /></svg>
          </button>
          <button className="ctl" type="button" aria-label="Zoom out" onClick={() => mapRef.current?.zoomOut()}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M5 12h14" /></svg>
          </button>
        </div>
        <div className="ctl-group">
          <button className="ctl" type="button" aria-label="Closest roads to my location" onClick={locate}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 11l18-8-8 18-2-8z" /></svg>
          </button>
        </div>
      </div>

      {layersOpen && (
        <div className="layer-menu" role="radiogroup" aria-label="Map style">
          {(Object.keys(MAP_STYLES) as MapStyleKey[]).map((k) => (
            <button
              key={k}
              type="button"
              role="radio"
              aria-checked={k === styleKey}
              className={`layer ${k === styleKey ? "on" : ""}`}
              onClick={() => changeStyle(k)}
            >
              <span className={`swatch swatch-${k}`} />
              {MAP_STYLES[k].label}
            </button>
          ))}
        </div>
      )}

      {showSheet && (
        <section className={`sheet ${sheetOpen ? "open" : ""}`} aria-label={selected ? "Road details" : "Closest roads"}>
          <button
            className="handle" type="button" onClick={() => setSheetOpen((v) => !v)}
            aria-label={sheetOpen ? "Collapse" : "Expand"}
          />
          {selected ? (
            <RoadDetails
              key={selected.properties.road_id}
              road={selected}
              onBack={nearest.length ? () => setSelected(null) : undefined}
              onClose={() => setSelected(null)}
            />
          ) : pin ? (
            <>
              <div className="sheet-head">
                <h2>Closest roads</h2>
                <button className="icon-btn" type="button" aria-label="Remove pin" onClick={clearPin}>
                  <Icon name="close" size={18} />
                </button>
              </div>
              <p className="sub">{pin.lat.toFixed(5)}, {pin.lng.toFixed(5)} · Hold anywhere to move the pin.</p>
              {finding && <p className="sub finding">Finding closest roads…</p>}
              {!finding && nearest.length === 0 && <p className="sub finding">No logging roads within 50 km.</p>}
              <ol className="results">
                {nearest.map((f) => {
                  const st = String(f.properties.status ?? "");
                  return (
                    <li key={f.properties.road_id}>
                      <button type="button" onClick={() => selectFromList(f)}>
                        <span className="dot" style={{ background: STATUS_COLORS[st] ?? OTHER_COLOR }} />
                        <span className="result-main">
                          <span className="result-name">{f.properties.name || "Unnamed road"}</span>
                          <span className="sub">
                            {[STATUS_LABELS[st] ?? st, f.properties.file_type].filter(Boolean).join(" · ")}
                          </span>
                        </span>
                        {f.properties.distance_m != null && (
                          <span className="distance">{fmtDistance(f.properties.distance_m)}</span>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ol>
            </>
          ) : null}
        </section>
      )}

      {toast && <div className="toast" role="status">{toast}</div>}
    </>
  );
}
