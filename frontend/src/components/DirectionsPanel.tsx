"use client";

import type { Endpoint } from "@/lib/routing";
import PlaceField, { type QuickOption } from "@/components/PlaceField";
import { Icon } from "@/components/ui";

export type Which = "start" | "end";

type Props = {
  start: Endpoint | null;
  end: Endpoint | null;
  /** Which field the next press-and-hold on the map fills, if the user asked to pick on the map. */
  picking: Which | null;
  onChange: (which: Which, value: Endpoint | null) => void;
  onPickOnMap: (which: Which | null) => void;
  onUseMyLocation: (which: Which) => void;
  onSwap: () => void;
  onClose: () => void;
  getProximity: () => [number, number] | null;
};

/**
 * Replaces the search bar while in directions mode: Start (A) and End (B) fields,
 * a "pick on map" button for each, swap, and a back button that leaves directions.
 */
export default function DirectionsPanel({
  start, end, picking, onChange, onPickOnMap, onUseMyLocation, onSwap, onClose, getProximity,
}: Props) {
  const quick = (which: Which): QuickOption[] => [
    { key: "me", label: "Your location", sub: "Uses this device’s GPS", onPick: () => onUseMyLocation(which) },
    { key: "map", label: "Choose on map", sub: "Then press and hold the map", onPick: () => onPickOnMap(which) },
  ];

  const row = (which: Which, value: Endpoint | null) => (
    <div className={`dir-row ${picking === which ? "picking" : ""}`}>
      <span className={`dir-mark ${which}`} aria-hidden="true">{which === "start" ? "A" : "B"}</span>
      <PlaceField
        label={which === "start" ? "Start" : "End"}
        placeholder={which === "start" ? "Start: place, lat, lon or hold map" : "End: place, lat, lon or hold map"}
        value={value}
        onChange={(v) => onChange(which, v)}
        getProximity={getProximity}
        quickOptions={quick(which)}
        autoFocus={which === "start" ? !start : !!start && !end}
      />
      <button
        type="button"
        className={`dir-tool ${picking === which ? "on" : ""}`}
        aria-pressed={picking === which}
        aria-label={`Choose ${which} on the map`}
        title="Choose on map"
        onClick={() => onPickOnMap(picking === which ? null : which)}
      >
        <Icon name="target" size={17} />
      </button>
    </div>
  );

  return (
    <div className="dir" role="group" aria-label="Directions">
      <div className="dir-card">
        <button className="dir-back" type="button" aria-label="Close directions" onClick={onClose}>
          <Icon name="back" size={18} />
        </button>
        <div className="dir-fields">
          {row("start", start)}
          <span className="dir-dots" aria-hidden="true" />
          {row("end", end)}
        </div>
        <button
          className="dir-swap" type="button" aria-label="Swap start and end" title="Swap"
          onClick={onSwap} disabled={!start && !end}
        >
          <Icon name="swap" size={17} />
        </button>
      </div>
    </div>
  );
}
