"use client";

import { useEffect, useRef, useState } from "react";
import type { Map as MLMap, Marker, LngLatLike } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { MAP_STYLES, MAPTILER_KEY, styleUrl, type MapStyleKey } from "@/lib/mapStyles";

type Pin = { lng: number; lat: number };

const KELOWNA: LngLatLike = [-119.475, 49.885];
const HOLD_MS = 500;
const MOVE_TOLERANCE_PX = 8;

export default function RouteMap() {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MLMap | null>(null);
  const markerRef = useRef<Marker | null>(null);
  const [styleKey, setStyleKey] = useState<MapStyleKey>("dark");
  const [pin, setPin] = useState<Pin | null>(null);
  const [showSheet, setShowSheet] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [query, setQuery] = useState("");

  function flash(msg: string) {
    setToast(msg);
    window.setTimeout(() => setToast((t) => (t === msg ? null : t)), 1800);
  }

  function removePin() {
    markerRef.current?.remove();
    markerRef.current = null;
    setPin(null);
    setShowSheet(false);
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
        style: styleUrl("dark"),
        center: KELOWNA,
        zoom: 12,
        attributionControl: { compact: true },
      });
      map = m;
      mapRef.current = m;

      const placePin = (lng: number, lat: number) => {
        let marker = markerRef.current;
        if (!marker) {
          const el = document.createElement("div");
          el.className = "pin";
          el.innerHTML = '<span class="pin-head"></span><span class="pin-stem"></span><span class="pin-shadow"></span>';
          el.addEventListener("click", (ev) => {
            ev.stopPropagation();
            setShowSheet(true);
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
        setPin({ lng, lat });
        setShowSheet(true);
      };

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
    })();

    return () => {
      cancelled = true;
      markerRef.current = null;
      map?.remove();
      mapRef.current = null;
    };
  }, []);

  function changeStyle(key: MapStyleKey) {
    setStyleKey(key);
    mapRef.current?.setStyle(styleUrl(key));
  }

  async function search(e: React.FormEvent) {
    e.preventDefault();
    const q = query.trim();
    const map = mapRef.current;
    if (!q || !map) return;
    const { lng, lat } = map.getCenter();
    try {
      const res = await fetch(
        `https://api.maptiler.com/geocoding/${encodeURIComponent(q)}.json?key=${MAPTILER_KEY}&proximity=${lng},${lat}&limit=1`,
      );
      const data = await res.json();
      const hit = data.features?.[0];
      if (!hit) {
        flash(`No place matches "${q}"`);
        return;
      }
      if (hit.bbox) map.fitBounds(hit.bbox, { padding: 60, maxZoom: 15 });
      else map.flyTo({ center: hit.center, zoom: 14 });
    } catch {
      flash("Search isn't available right now");
    }
  }

  function locate() {
    if (!navigator.geolocation) {
      flash("Location isn't available on this device");
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => mapRef.current?.flyTo({ center: [pos.coords.longitude, pos.coords.latitude], zoom: 14 }),
      () => flash("Couldn't get your location"),
    );
  }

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
              <path d="M28 12 L33 28 L23 28 Z" fill="#F5F5F5" />
              <path d="M28 44 L33 28 L23 28 Z" fill="#5E5E5E" />
            </g>
          </svg>
          Rerouted
        </div>
        <select
          className="style-select"
          value={styleKey}
          onChange={(e) => changeStyle(e.target.value as MapStyleKey)}
          aria-label="Map style"
        >
          {(Object.keys(MAP_STYLES) as MapStyleKey[]).map((k) => (
            <option key={k} value={k}>{MAP_STYLES[k].label}</option>
          ))}
        </select>
      </header>

      <form className="search" onSubmit={search} role="search">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#8F8F8F" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <circle cx="11" cy="11" r="7" />
          <path d="M20 20l-3.5-3.5" />
        </svg>
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search places"
          aria-label="Search places"
        />
      </form>

      <div className="controls">
        <div className="ctl-group">
          <button className="ctl" type="button" aria-label="Zoom in" onClick={() => mapRef.current?.zoomIn()}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M12 5v14M5 12h14" /></svg>
          </button>
          <button className="ctl" type="button" aria-label="Zoom out" onClick={() => mapRef.current?.zoomOut()}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M5 12h14" /></svg>
          </button>
        </div>
        <div className="ctl-group">
          <button className="ctl" type="button" aria-label="Center on my location" onClick={locate}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 11l18-8-8 18-2-8z" /></svg>
          </button>
        </div>
      </div>

      {pin && showSheet && (
        <section className="sheet" aria-label="Dropped pin">
          <button className="sheet-close" type="button" aria-label="Close" onClick={() => setShowSheet(false)}>×</button>
          <h2>Dropped pin</h2>
          <p>{pin.lat.toFixed(5)}, {pin.lng.toFixed(5)} · Hold anywhere else to move it.</p>
          <button className="sheet-btn" type="button" onClick={removePin}>Remove pin</button>
        </section>
      )}

      {toast && <div className="toast" role="status">{toast}</div>}
    </>
  );
}
