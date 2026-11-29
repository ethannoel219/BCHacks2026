"use client";

import { useEffect, useId, useRef, useState } from "react";
import { searchPlaces, type Place } from "@/lib/geocoding";

type Status = "idle" | "loading" | "ready" | "error";

const MIN_CHARS = 2;
const DEBOUNCE_MS = 250;

type Props = {
  /** Current map centre as [lng, lat]; nearby results rank first. */
  getProximity: () => [number, number] | null;
  onSelect: (place: Place) => void;
  onClear?: () => void;
};

/** Id used for the "these are coordinates" result, so the map knows to find the closest road. */
export const COORDS_PLACE_ID = "coords";

/**
 * "50.12, -119.4" (lat, lon) -> a Place at that point. If the first number can't be a
 * latitude, assume "lon, lat" was typed and swap. Returns null if it isn't coordinates.
 */
export function coordsPlace(text: string): Place | null {
  if (!/^\s*-?\d+(\.\d+)?\s*[,\s]\s*-?\d+(\.\d+)?\s*$/.test(text)) return null;
  let [lat, lon] = text.match(/-?\d+(\.\d+)?/g)!.map(Number);
  if (Math.abs(lat) > 90) [lat, lon] = [lon, lat];
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  const name = `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
  return { id: COORDS_PLACE_ID, name, label: `${name}, Find the closest road here`, center: [lon, lat] };
}

function subtitle(place: Place) {
  if (place.id === COORDS_PLACE_ID) return "Find the closest road here";
  const rest = place.label.startsWith(`${place.name}, `) ? place.label.slice(place.name.length + 2) : place.label;
  return rest.replace(/,\s*Canada$/, "");
}

export default function PlaceSearch({ getProximity, onSelect, onClear }: Props) {
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const timerRef = useRef<number | undefined>(undefined);
  const selectOnLoadRef = useRef(false);
  const onSelectRef = useRef(onSelect);

  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Place[]>([]);
  const [status, setStatus] = useState<Status>("idle");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);

  useEffect(() => {
    onSelectRef.current = onSelect;
  });

  useEffect(() => {
    return () => {
      window.clearTimeout(timerRef.current);
      abortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (active >= 0) document.getElementById(`${listId}-${active}`)?.scrollIntoView({ block: "nearest" });
  }, [active, listId]);

  function cancelPending() {
    window.clearTimeout(timerRef.current);
    abortRef.current?.abort();
    selectOnLoadRef.current = false;
  }

  function choose(place: Place) {
    cancelPending();
    setQuery(place.id === COORDS_PLACE_ID ? place.name : place.label);
    setOpen(false);
    setStatus("ready");
    onSelectRef.current(place);
  }

  async function run(q: string) {
    abortRef.current?.abort();
    const coords = coordsPlace(q);
    if (coords) {
      setResults([coords]);
      setActive(0);
      setStatus("ready");
      if (selectOnLoadRef.current) choose(coords);
      selectOnLoadRef.current = false;
      return;
    }
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setStatus("loading");
    try {
      const found = await searchPlaces(q, { proximity: getProximity(), signal: ctrl.signal });
      if (ctrl.signal.aborted) return;
      setResults(found);
      setActive(found.length ? 0 : -1);
      setStatus("ready");
      if (selectOnLoadRef.current && found[0]) choose(found[0]);
      selectOnLoadRef.current = false;
    } catch (err) {
      if (ctrl.signal.aborted || (err instanceof DOMException && err.name === "AbortError")) return;
      selectOnLoadRef.current = false;
      setResults([]);
      setActive(-1);
      setStatus("error");
    }
  }

  function handleChange(e: React.ChangeEvent<HTMLInputElement>) {
    const value = e.target.value;
    setQuery(value);
    setOpen(true);
    cancelPending();
    if (value.trim().length < MIN_CHARS) {
      setResults([]);
      setActive(-1);
      setStatus("idle");
      return;
    }
    setStatus("loading");
    timerRef.current = window.setTimeout(() => void run(value.trim()), DEBOUNCE_MS);
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const q = query.trim();
    if (q.length < MIN_CHARS) return;
    if (status === "ready" && results.length) {
      choose(results[active >= 0 ? active : 0]);
    } else if (status === "ready") {
      return; // nothing matched; keep showing the empty state
    } else if (status === "loading") {
      selectOnLoadRef.current = true; // pick the top hit as soon as it arrives
    } else {
      selectOnLoadRef.current = true; // error/idle: retry now
      window.clearTimeout(timerRef.current);
      void run(q);
    }
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (!results.length) return;
      e.preventDefault();
      setOpen(true);
      const dir = e.key === "ArrowDown" ? 1 : -1;
      setActive((i) => (i + dir + results.length) % results.length);
    } else if (e.key === "Escape") {
      e.preventDefault();
      if (open) setOpen(false);
      else if (query) clear();
    }
  }

  function clear() {
    cancelPending();
    setQuery("");
    setResults([]);
    setActive(-1);
    setStatus("idle");
    setOpen(false);
    inputRef.current?.focus();
    onClear?.();
  }

  const q = query.trim();
  const showPanel = open && q.length >= MIN_CHARS && status !== "idle";
  const showResults = showPanel && results.length > 0;
  const message =
    status === "loading"
      ? "Searching…"
      : status === "error"
        ? "Search isn’t available right now. Press Enter to retry."
        : `No places in British Columbia match “${q}”`;

  return (
    <div
      className="search"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      <form className="search-box" onSubmit={handleSubmit} role="search">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#8F8F8F" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <circle cx="11" cy="11" r="7" />
          <path d="M20 20l-3.5-3.5" />
        </svg>
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-label="Search places"
          aria-autocomplete="list"
          aria-expanded={showResults}
          aria-controls={showResults ? listId : undefined}
          aria-activedescendant={showResults && active >= 0 ? `${listId}-${active}` : undefined}
          value={query}
          onChange={handleChange}
          onFocus={() => setOpen(true)}
          onKeyDown={handleKeyDown}
          placeholder="Search places or lat, lon"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="search"
        />
        {status === "loading" && <span className="search-spinner" aria-hidden="true" />}
        {query && (
          <button className="search-clear" type="button" aria-label="Clear search" onClick={clear}>
            ×
          </button>
        )}
      </form>

      {showResults && (
        <ul className="search-list" id={listId} role="listbox" aria-label="Search results">
          {results.map((p, i) => (
            <li
              key={`${p.id}-${i}`}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              className="search-item"
              onMouseDown={(e) => e.preventDefault()}
              onMouseMove={() => active !== i && setActive(i)}
              onClick={() => choose(p)}
            >
              <span className="search-item-name">{p.name}</span>
              <span className="search-item-sub">{subtitle(p)}</span>
            </li>
          ))}
        </ul>
      )}
      {showPanel && !showResults && (
        <div className="search-list search-status" role="status">
          {message}
        </div>
      )}
    </div>
  );
}
