"use client";

import { useEffect, useRef, useState } from "react";
import type { Map as MLMap, Marker, LngLatLike, LngLatBoundsLike } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import {
  MAP_STYLES, MAPTILER_KEY, OTHER_COLOR, STATUS_COLORS, STATUS_LABELS, previewUrl, styleUrl, type MapStyleKey,
} from "@/lib/mapStyles";
import type { Place } from "@/lib/geocoding";
import { fetchNearestRoads, RoadsNotConfiguredError, type RoadFeature } from "@/lib/roads";
import { ROAD_LAYERS, ROADS_MIN_ZOOM, useRoadsViewport } from "@/hooks/useRoadsViewport";
import PlaceSearch, { COORDS_PLACE_ID } from "@/components/PlaceSearch";
import RoadDetails from "@/components/RoadDetails";
import { SPLASH_SETTLE_MS } from "@/components/Splash";
import { Icon, fmtDistance } from "@/components/ui";
import DirectionsPanel, { type Which } from "@/components/DirectionsPanel";
import RouteSheet from "@/components/RouteSheet";
import { useRouteLayer } from "@/hooks/useRouteLayer";
import { fetchRoute, haversine, type Endpoint, type RouteLeg, type RouteResult } from "@/lib/routing";

type Pin = { lng: number; lat: number };
type Mode = "explore" | "directions";

const coordLabel = (lng: number, lat: number) => `${lat.toFixed(5)}, ${lng.toFixed(5)}`;

const KELOWNA: LngLatLike = [-119.475, 49.885];
const HOLD_MS = 550;
const MOVE_TOLERANCE_PX = 8;
const ALL_STATUSES = ["ACTIVE", "PENDING", "RETIRED"];

const PIN_SVG =
  '<svg class="pin-svg" width="30" height="39" viewBox="0 0 30 39" aria-hidden="true">' +
  '<ellipse class="pin-shadow" cx="15" cy="37.6" rx="5" ry="1.4"/>' +
  '<g class="pin-body">' +
  '<path d="M15 1.5C7.6 1.5 1.5 7.4 1.5 14.7c0 9.6 11.4 20.3 12.6 21.4a1.3 1.3 0 0 0 1.8 0c1.2-1.1 12.6-11.8 12.6-21.4C28.5 7.4 22.4 1.5 15 1.5z" fill="#E5484D" stroke="#FFFFFF" stroke-width="2"/>' +
  '<circle cx="15" cy="14.6" r="4.6" fill="#FFFFFF"/>' +
  "</g></svg>";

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
  const [styleKey, setStyleKey] = useState<MapStyleKey>("dark");
  const [menu, setMenu] = useState<"style" | "roads" | null>(null);
  const [pin, setPin] = useState<Pin | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const [statuses, setStatuses] = useState<string[]>(ALL_STATUSES);
  const [visibleRoads, setVisibleRoads] = useState<RoadFeature[]>([]);
  const [roadsHint, setRoadsHint] = useState<string | null>(null);
  const [nearest, setNearest] = useState<RoadFeature[]>([]);
  const [finding, setFinding] = useState(false);
  const [nearestError, setNearestError] = useState<string | null>(null);
  const [selected, setSelected] = useState<RoadFeature | null>(null);
  const [sheetOpen, setSheetOpen] = useState(true);

  // ---- directions (routing) ----
  const [mode, setMode] = useState<Mode>("explore");
  const [start, setStart] = useState<Endpoint | null>(null);
  const [end, setEnd] = useState<Endpoint | null>(null);
  const [picking, setPicking] = useState<Which | null>(null);
  const [route, setRoute] = useState<RouteResult | null>(null);
  const [routing, setRouting] = useState(false);
  const [routeError, setRouteError] = useState<string | null>(null);
  const [routeAttempt, setRouteAttempt] = useState(0);
  const startMarkerRef = useRef<Marker | null>(null);
  const endMarkerRef = useRef<Marker | null>(null);
  /** Press-and-hold goes here first; returns true if directions mode used the point. */
  const holdRef = useRef<(lng: number, lat: number) => boolean>(() => false);

  // Latest values for map event handlers created once in the setup effect.
  const live = useRef({ visibleRoads, statuses, mode });
  useEffect(() => {
    live.current = { visibleRoads, statuses, mode };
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
    onLoaded: (roads, { truncated, zoomedOut }) => {
      setVisibleRoads(roads);
      setRoadsHint(zoomedOut ? "Zoom in to see logging roads" : truncated ? "Zoom in for more roads" : null);
    },
  });
  useRouteLayer(map, mode === "directions" ? route : null, theme.casing);

  // Fetch the style previews up front so the picker never opens on empty boxes.
  useEffect(() => {
    if (!MAPTILER_KEY) return;
    for (const k of Object.keys(MAP_STYLES) as MapStyleKey[]) new Image().src = previewUrl(k);
  }, []);

  // Whole UI follows the map: light panels on Terrain/Light, dark on Dark.
  useEffect(() => {
    document.documentElement.dataset.theme = theme.ui;
    document.querySelector('meta[name="theme-color"]')
      ?.setAttribute("content", theme.ui === "dark" ? "#1F1F1F" : "#FFFFFF");
  }, [theme.ui]);

  /** Zoom so `bounds` sits in the part of the map not covered by the search bar and sheet. */
  function fitVisible(bounds: LngLatBoundsLike, maxZoom = 14, focus?: Pin) {
    const map = mapRef.current;
    if (!map) return;
    const h = containerRef.current?.clientHeight ?? 800;
    // Directions mode has a taller panel at the top (two fields instead of one search bar).
    const top = live.current.mode === "directions" ? 200 : 150;
    const padding = { top, right: 56, bottom: Math.round(h * 0.45), left: 40 };
    const camera = map.cameraForBounds(bounds, { padding, maxZoom });
    // Long roads would zoom out past where roads load; stay in and centre on the pin instead.
    if (focus && camera?.zoom != null && camera.zoom < ROADS_MIN_ZOOM) {
      map.easeTo({ center: [focus.lng, focus.lat], zoom: ROADS_MIN_ZOOM + 0.5, padding, duration: 900 });
      return;
    }
    map.fitBounds(bounds, { padding, maxZoom, duration: 900 });
  }

  async function findNearest(p: Pin) {
    setSelected(null);
    setNearest([]);
    setNearestError(null);
    setSheetOpen(true);
    setFinding(true);
    try {
      const roads = await fetchNearestRoads(p.lng, p.lat, { limit: 5, statuses: live.current.statuses });
      setNearest(roads);
      if (roads.length) fitVisible(boundsOf(roads, p), 14, p);
    } catch (err) {
      setNearestError(
        err instanceof RoadsNotConfiguredError
          ? "Road data isn't connected yet."
          : "Couldn’t reach the road server.",
      );
    } finally {
      setFinding(false);
    }
  }

  function clearPin() {
    markerRef.current?.remove();
    markerRef.current = null;
    setPin(null);
    setNearest([]);
    setNearestError(null);
    setSelected(null);
  }

  useEffect(() => {
    if (!MAPTILER_KEY || !containerRef.current) return;
    let cancelled = false;
    let map: MLMap | null = null;

    (async () => {
      // Let the splash's compass finish drawing first; building the map at the same time makes it stutter.
      if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        await new Promise((r) => setTimeout(r, SPLASH_SETTLE_MS));
      }
      const maplibregl = await import("maplibre-gl");
      if (cancelled || !containerRef.current) return;
      // The bundler can't serve MapLibre's worker from node_modules; postinstall copies it into public/.
      maplibregl.setWorkerUrl("/maplibre/maplibre-gl-worker.mjs");

      const m = new maplibregl.Map({
        container: containerRef.current,
        style: styleUrl("dark"),
        center: KELOWNA,
        zoom: 12,
        // MapTiler's terms require the credit; it's shown as a small line instead of the "i" button.
        attributionControl: false,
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
          el.innerHTML = PIN_SVG;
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

      // Press and hold to drop a pin. A ring fills while you hold; letting go, dragging,
      // zooming, or a second finger cancels it. Pointer events on window catch a release
      // anywhere, so a quick click can never turn into a pin.
      const surface = m.getCanvasContainer();
      const ring = document.createElement("div");
      ring.className = "hold-ring";
      let holdTimer: number | undefined;
      let startX = 0;
      let startY = 0;
      let pointers = 0;
      const cancelHold = () => {
        window.clearTimeout(holdTimer);
        holdTimer = undefined;
        ring.remove();
      };
      surface.addEventListener("pointerdown", (e) => {
        pointers += 1;
        if (pointers > 1 || !e.isPrimary || e.button !== 0) return cancelHold();
        const rect = surface.getBoundingClientRect();
        startX = e.clientX;
        startY = e.clientY;
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;
        ring.style.left = `${x}px`;
        ring.style.top = `${y}px`;
        surface.appendChild(ring);
        holdTimer = window.setTimeout(() => {
          ring.remove();
          const at = m.unproject([x, y]);
          // In directions mode a hold sets the start or end instead of dropping the closest-roads pin.
          if (holdRef.current(at.lng, at.lat)) {
            navigator.vibrate?.(30);
            justDropped = true;
            return;
          }
          placePin(at.lng, at.lat);
        }, HOLD_MS);
      });
      const onMove = (e: PointerEvent) => {
        if (holdTimer && Math.hypot(e.clientX - startX, e.clientY - startY) > MOVE_TOLERANCE_PX) cancelHold();
      };
      const onUp = () => {
        pointers = Math.max(0, pointers - 1);
        cancelHold();
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
      for (const ev of ["dragstart", "zoomstart", "rotatestart", "pitchstart"] as const) m.on(ev, cancelHold);
      m.once("remove", () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
      });

      // Tap a road to open its details. (Skipped right after a hold, which ends in a click too.)
      m.on("click", (e) => {
        setMenu(null);
        if (justDropped) {
          justDropped = false;
          return;
        }
        const layers = ROAD_LAYERS.filter((l) => m.getLayer(l));
        if (!layers.length) return;
        const r = 12; // generous hit box so thin lines are easy to tap
        const hit = m.queryRenderedFeatures(
          [[e.point.x - r, e.point.y - r], [e.point.x + r, e.point.y + r]],
          { layers },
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
      for (const layer of ROAD_LAYERS) {
        m.on("mouseenter", layer, () => { m.getCanvas().style.cursor = "pointer"; });
        m.on("mouseleave", layer, () => { m.getCanvas().style.cursor = ""; });
      }
    })();

    return () => {
      cancelled = true;
      markerRef.current = null;
      searchMarkerRef.current = null;
      startMarkerRef.current = null;
      endMarkerRef.current = null;
      map?.remove();
      mapRef.current = null;
    };
    // findNearest only uses refs and state setters, so the map is set up once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function changeStyle(key: MapStyleKey) {
    setMenu(null);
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
    if (mode === "directions") {
      locateEndpoint("start");
      return;
    }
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

  // ------------------------------------------------------------------ directions
  function setEndpoint(which: Which, value: Endpoint | null) {
    if (which === "start") setStart(value);
    else setEnd(value);
    setPicking(null);
  }

  // Hold on the map: fill the field the user asked for, else the first empty one, else the end.
  useEffect(() => {
    holdRef.current = (lng, lat) => {
      if (mode !== "directions") return false;
      setSelected(null);
      setSheetOpen(true);
      setEndpoint(picking ?? (!start ? "start" : "end"), { lng, lat, label: coordLabel(lng, lat) });
      return true;
    };
  });

  function enterDirections() {
    setMenu(null);
    setMode("directions");
    setSheetOpen(true);
    // A dropped pin becomes the start, so "closest roads" flows straight into "route from here".
    if (pin && !start) setStart({ ...pin, label: "Dropped pin" });
    markerRef.current?.remove();
    markerRef.current = null;
    setPin(null);
    setNearest([]);
    setNearestError(null);
    setSelected(null);
    clearSearchMarker();
  }

  function exitDirections() {
    setMode("explore");
    setStart(null);
    setEnd(null);
    setPicking(null);
    setRoute(null);
    setRouteError(null);
    setSelected(null);
  }

  function locateEndpoint(which: Which) {
    if (!navigator.geolocation) {
      flash("Location isn't available on this device");
      return;
    }
    flash("Finding your location…");
    navigator.geolocation.getCurrentPosition(
      (pos) => setEndpoint(which, { lng: pos.coords.longitude, lat: pos.coords.latitude, label: "Your location" }),
      () => flash("Couldn't get your location"),
      { enableHighAccuracy: true, timeout: 15000 },
    );
  }

  function swapEnds() {
    setStart(end);
    setEnd(start);
  }

  /** "Route here" from a road's details: end at the point on the road closest to the start (or pin, or map centre). */
  function routeToRoad(f: RoadFeature) {
    const c = mapRef.current?.getCenter();
    const from = start ?? (pin ? { ...pin, label: "Dropped pin" } : null);
    const ref: [number, number] = from ? [from.lng, from.lat] : c ? [c.lng, c.lat] : [0, 0];
    const pts = coordsOf(f).map((p) => [p[0], p[1]] as [number, number]);
    let best = pts[0];
    for (const pt of pts) if (haversine(ref, pt) < haversine(ref, best)) best = pt;
    const target: Endpoint = { lng: best[0], lat: best[1], label: f.properties.name || "Unnamed road" };
    if (mode !== "directions") enterDirections();
    if (from && !start) setStart(from);
    setEnd(target);
    setPicking(null);
    setSelected(null);
  }

  // Ask for a route whenever both ends are set (or the user retries).
  useEffect(() => {
    if (mode !== "directions" || !start || !end) {
      setRoute(null);
      setRouteError(null);
      setRouting(false);
      return;
    }
    const ctrl = new AbortController();
    setRouting(true);
    setRouteError(null);
    setRoute(null);
    fetchRoute(start, end, { signal: ctrl.signal })
      .then((r) => {
        if (ctrl.signal.aborted) return;
        setRoute(r);
        setSheetOpen(true);
        fitVisible(r.bbox, 15);
      })
      .catch((err) => {
        if (ctrl.signal.aborted || (err instanceof DOMException && err.name === "AbortError")) return;
        setRouteError(err instanceof Error ? err.message : "Couldn’t find a route.");
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setRouting(false);
      });
    return () => ctrl.abort();
    // fitVisible only reads refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, start, end, routeAttempt]);

  // A and B markers. Drag either one to move it.
  useEffect(() => {
    if (!map) return;
    let cancelled = false;
    (async () => {
      const { Marker: MLMarker } = await import("maplibre-gl");
      if (cancelled) return;
      const sync = (ref: { current: Marker | null }, value: Endpoint | null, which: Which) => {
        if (!value || mode !== "directions") {
          ref.current?.remove();
          ref.current = null;
          return;
        }
        if (!ref.current) {
          const el = document.createElement("div");
          el.className = `route-end ${which}`;
          el.textContent = which === "start" ? "A" : "B";
          el.setAttribute("aria-hidden", "true");
          const marker = new MLMarker({ element: el, draggable: true });
          marker.on("dragend", () => {
            const ll = marker.getLngLat();
            setEndpoint(which, { lng: ll.lng, lat: ll.lat, label: coordLabel(ll.lng, ll.lat) });
          });
          ref.current = marker;
        }
        ref.current.setLngLat([value.lng, value.lat]).addTo(map);
      };
      sync(startMarkerRef, start, "start");
      sync(endMarkerRef, end, "end");
    })();
    return () => {
      cancelled = true;
    };
    // setEndpoint only uses state setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, mode, start, end]);

  function focusLeg(leg: RouteLeg) {
    const xs = leg.coordinates.map((p) => p[0]);
    const ys = leg.coordinates.map((p) => p[1]);
    fitVisible([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], 15);
  }

  const directions = mode === "directions";
  const showSheet = Boolean(directions || pin || selected);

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
        <div className="top-actions">
          <button
            className={`top-btn ${directions ? "on" : ""}`} type="button" aria-label="Directions"
            aria-pressed={directions} onClick={() => (directions ? exitDirections() : enterDirections())}
          >
            <Icon name="route" size={18} />
          </button>
          <button
            className={`top-btn ${menu === "roads" ? "on" : ""}`} type="button" aria-label="Road types"
            aria-expanded={menu === "roads"} onClick={() => setMenu((v) => (v === "roads" ? null : "roads"))}
          >
            <Icon name="road" size={18} />
            {statuses.length < ALL_STATUSES.length && <span className="top-badge" aria-hidden="true" />}
          </button>
          <button
            className={`top-btn ${menu === "style" ? "on" : ""}`} type="button" aria-label="Map style"
            aria-expanded={menu === "style"} onClick={() => setMenu((v) => (v === "style" ? null : "style"))}
          >
            <Icon name="layers" size={18} />
          </button>
        </div>
      </header>

      {directions ? (
        <DirectionsPanel
          start={start}
          end={end}
          picking={picking}
          onChange={setEndpoint}
          onPickOnMap={setPicking}
          onUseMyLocation={locateEndpoint}
          onSwap={swapEnds}
          onClose={exitDirections}
          getProximity={getProximity}
        />
      ) : (
        <PlaceSearch getProximity={getProximity} onSelect={goToPlace} onClear={clearSearchMarker} />
      )}

      {directions && picking ? (
        <span className="hint dir-open pick-hint" role="status">
          Press and hold the map to set the {picking === "start" ? "start (A)" : "end (B)"}
        </span>
      ) : (
        roadsHint && <span className={`hint ${directions ? "dir-open" : ""}`}>{roadsHint}</span>
      )}

      <div className={`controls ${directions ? "dir-open" : ""}`}>
        <div className="ctl-group">
          <button className="ctl" type="button" aria-label="Zoom in" onClick={() => mapRef.current?.zoomIn()}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M12 5v14M5 12h14" /></svg>
          </button>
          <button className="ctl" type="button" aria-label="Zoom out" onClick={() => mapRef.current?.zoomOut()}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M5 12h14" /></svg>
          </button>
        </div>
        <div className="ctl-group">
          <button
            className="ctl" type="button" onClick={locate}
            aria-label={directions ? "Start from my location" : "Closest roads to my location"}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 11l18-8-8 18-2-8z" /></svg>
          </button>
        </div>
      </div>

      {menu === "roads" && (
        <div className="top-menu road-menu" role="group" aria-label="Road types">
          <p className="menu-title">Road types</p>
          {ALL_STATUSES.map((s) => (
            <button
              key={s}
              type="button"
              className={`road-toggle ${statuses.includes(s) ? "on" : ""}`}
              aria-pressed={statuses.includes(s)}
              onClick={() => toggleStatus(s)}
            >
              <span className="dot" style={{ background: STATUS_COLORS[s] }} />
              <span className="road-toggle-label">{STATUS_LABELS[s]}</span>
              <span className="check" aria-hidden="true">{statuses.includes(s) ? "✓" : ""}</span>
            </button>
          ))}
        </div>
      )}

      {menu === "style" && (
        <div className="top-menu layer-menu" role="radiogroup" aria-label="Map style">
          {(Object.keys(MAP_STYLES) as MapStyleKey[]).map((k) => (
            <button
              key={k}
              type="button"
              role="radio"
              aria-checked={k === styleKey}
              className={`layer ${k === styleKey ? "on" : ""}`}
              onClick={() => changeStyle(k)}
            >
              <span className="swatch" style={{ backgroundImage: `url(${previewUrl(k)})` }} />
              {MAP_STYLES[k].label}
            </button>
          ))}
        </div>
      )}

      {showSheet && (
        <section
          className={`sheet ${sheetOpen ? "open" : ""}`}
          aria-label={selected ? "Road details" : directions ? "Directions" : "Closest roads"}
        >
          <button
            className="handle" type="button" onClick={() => setSheetOpen((v) => !v)}
            aria-label={sheetOpen ? "Collapse" : "Expand"}
          />
          {selected ? (
            <RoadDetails
              key={selected.properties.road_id}
              road={selected}
              onBack={nearest.length || directions ? () => setSelected(null) : undefined}
              onClose={() => setSelected(null)}
              onRouteHere={() => routeToRoad(selected)}
            />
          ) : directions ? (
            <RouteSheet
              start={start}
              end={end}
              route={route}
              routing={routing}
              error={routeError}
              onRetry={() => setRouteAttempt((n) => n + 1)}
              onClose={exitDirections}
              onFocusLeg={focusLeg}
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
              {!finding && nearestError && (
                <div className="finding sheet-error">
                  <p className="sub">{nearestError}</p>
                  <button className="retry" type="button" onClick={() => void findNearest(pin)}>Try again</button>
                </div>
              )}
              {!finding && !nearestError && nearest.length === 0 && (
                <p className="sub finding">No logging roads within 50 km.</p>
              )}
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
                        {f.properties.quality && (
                          <span className="grade" title={f.properties.quality.summary}>
                            {f.properties.quality.grade}
                          </span>
                        )}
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

      <p className="credit">
        <a href="https://www.maptiler.com/copyright/" target="_blank" rel="noreferrer">© MapTiler</a>{" "}
        <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap</a>
      </p>

      {toast && <div className="toast" role="status">{toast}</div>}
    </>
  );
}
