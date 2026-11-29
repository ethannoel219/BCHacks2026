"use client";

import { useEffect, useId, useRef, useState } from "react";
import { searchPlaces, type Place } from "@/lib/geocoding";
import type { Endpoint } from "@/lib/routing";
import { COORDS_PLACE_ID, coordsPlace } from "@/components/PlaceSearch";

const MIN_CHARS = 2;
const DEBOUNCE_MS = 250;

/** An extra choice shown at the top of the list when the field is empty, e.g. "Your location". */
export type QuickOption = { key: string; label: string; sub?: string; onPick: () => void };

type Option = { key: string; label: string; sub?: string; pick: () => void };

type Props = {
  /** Visible to screen readers only; the A/B badge beside the field shows it visually. */
  label: string;
  placeholder: string;
  value: Endpoint | null;
  onChange: (value: Endpoint | null) => void;
  getProximity: () => [number, number] | null;
  quickOptions?: QuickOption[];
  autoFocus?: boolean;
};

/**
 * One directions field (Start or End). Same search as the main search bar: place names in BC,
 * or "lat, lon". Picking a result calls onChange with the point; clearing the field calls onChange(null).
 */
export default function PlaceField({ label, placeholder, value, onChange, getProximity, quickOptions = [], autoFocus }: Props) {
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const timerRef = useRef<number | undefined>(undefined);
  const abortRef = useRef<AbortController | null>(null);

  const [query, setQuery] = useState(value?.label ?? "");
  const [results, setResults] = useState<Place[]>([]);
  const [status, setStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);

  // Show the chosen point's name when it's set from outside (map hold, swap, "Route here").
  const shownLabel = value?.label ?? "";
  useEffect(() => {
    setQuery(shownLabel);
    setOpen(false);
  }, [shownLabel, value?.lng, value?.lat]);

  useEffect(() => () => {
    window.clearTimeout(timerRef.current);
    abortRef.current?.abort();
  }, []);

  function cancelPending() {
    window.clearTimeout(timerRef.current);
    abortRef.current?.abort();
  }

  async function run(q: string) {
    const coords = coordsPlace(q);
    if (coords) {
      setResults([coords]);
      setActive(0);
      setStatus("ready");
      return;
    }
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    try {
      const found = await searchPlaces(q, { proximity: getProximity(), signal: ctrl.signal, limit: 5 });
      if (ctrl.signal.aborted) return;
      setResults(found);
      setActive(found.length ? 0 : -1);
      setStatus("ready");
    } catch (err) {
      if (ctrl.signal.aborted || (err instanceof DOMException && err.name === "AbortError")) return;
      setResults([]);
      setStatus("error");
    }
  }

  function choosePlace(place: Place) {
    cancelPending();
    setOpen(false);
    onChange({ lng: place.center[0], lat: place.center[1], label: place.name });
    inputRef.current?.blur();
  }

  function handleChange(e: React.ChangeEvent<HTMLInputElement>) {
    const v = e.target.value;
    setQuery(v);
    setOpen(true);
    cancelPending();
    if (!v.trim()) {
      setResults([]);
      setStatus("idle");
      setActive(-1);
      if (value) onChange(null);
      return;
    }
    if (v.trim().length < MIN_CHARS) {
      setResults([]);
      setStatus("idle");
      return;
    }
    setStatus("loading");
    timerRef.current = window.setTimeout(() => void run(v.trim()), DEBOUNCE_MS);
  }

  // Quick options only while the field is empty (or still showing the chosen value).
  const typing = query.trim() !== "" && query !== shownLabel;
  const options: Option[] = typing
    ? results.map((p, i) => ({
        key: `${p.id}-${i}`,
        label: p.name,
        sub: p.id === COORDS_PLACE_ID ? "Coordinates" : p.label.replace(`${p.name}, `, "").replace(/,\s*Canada$/, ""),
        pick: () => choosePlace(p),
      }))
    : quickOptions.map((o) => ({
        key: o.key,
        label: o.label,
        sub: o.sub,
        pick: () => {
          setOpen(false);
          inputRef.current?.blur();
          o.onPick();
        },
      }));

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (!options.length) return;
      e.preventDefault();
      setOpen(true);
      const dir = e.key === "ArrowDown" ? 1 : -1;
      setActive((i) => (i + dir + options.length) % options.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const opt = options[active >= 0 ? active : 0];
      if (opt && open) opt.pick();
    } else if (e.key === "Escape") {
      e.preventDefault();
      setOpen(false);
      setQuery(shownLabel);
    }
  }

  const message =
    status === "loading" ? "Searching…"
      : status === "error" ? "Search isn’t available right now."
        : typing && query.trim().length >= MIN_CHARS ? `No places in British Columbia match “${query.trim()}”` : null;
  const showList = open && options.length > 0;
  const showMessage = open && !showList && typing && message;

  return (
    <div
      className="field"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) {
          setOpen(false);
          if (query !== shownLabel) setQuery(shownLabel);
        }
      }}
    >
      <input
        ref={inputRef}
        type="text"
        role="combobox"
        aria-label={label}
        aria-autocomplete="list"
        aria-expanded={showList}
        aria-controls={showList ? listId : undefined}
        aria-activedescendant={showList && active >= 0 ? `${listId}-${active}` : undefined}
        value={query}
        placeholder={placeholder}
        onChange={handleChange}
        onFocus={(e) => {
          e.currentTarget.select();
          setOpen(true);
          setActive(-1);
        }}
        onKeyDown={handleKeyDown}
        autoFocus={autoFocus}
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="search"
      />
      {status === "loading" && typing && <span className="search-spinner" aria-hidden="true" />}
      {query && (
        <button
          className="search-clear" type="button" aria-label={`Clear ${label.toLowerCase()}`}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            cancelPending();
            setQuery("");
            setResults([]);
            setStatus("idle");
            onChange(null);
            inputRef.current?.focus();
          }}
        >
          ×
        </button>
      )}

      {showList && (
        <ul className="search-list field-list" id={listId} role="listbox" aria-label={`${label} suggestions`}>
          {options.map((o, i) => (
            <li
              key={o.key}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              className="search-item"
              onMouseDown={(e) => e.preventDefault()}
              onMouseMove={() => active !== i && setActive(i)}
              onClick={o.pick}
            >
              <span className="search-item-name">{o.label}</span>
              {o.sub && <span className="search-item-sub">{o.sub}</span>}
            </li>
          ))}
        </ul>
      )}
      {showMessage && <div className="search-list field-list search-status" role="status">{message}</div>}
    </div>
  );
}
