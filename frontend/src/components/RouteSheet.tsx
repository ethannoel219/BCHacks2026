"use client";

import type { Endpoint, RouteLeg, RouteResult } from "@/lib/routing";
import { OTHER_COLOR, STATUS_COLORS, STATUS_LABELS } from "@/lib/mapStyles";
import { Icon, fmtDistance, fmtDuration } from "@/components/ui";

type Props = {
  start: Endpoint | null;
  end: Endpoint | null;
  route: RouteResult | null;
  routing: boolean;
  error: string | null;
  onRetry: () => void;
  onClose: () => void;
  /** Zoom the map to one leg when its row is tapped. */
  onFocusLeg: (leg: RouteLeg) => void;
};

/** Bottom-sheet content in directions mode: prompt, loading, error, or the route summary and steps. */
export default function RouteSheet({ start, end, route, routing, error, onRetry, onClose, onFocusLeg }: Props) {
  const head = (
    <div className="sheet-head">
      <h2>Directions</h2>
      <button className="icon-btn" type="button" aria-label="Close directions" onClick={onClose}>
        <Icon name="close" size={18} />
      </button>
    </div>
  );

  if (!start || !end) {
    return (
      <>
        {head}
        <p className="sub">
          {!start ? "Choose a start" : "Now choose an end"}: search a place, type lat, lon, or press and hold the map.
        </p>
      </>
    );
  }

  if (routing) {
    return (
      <>
        {head}
        <p className="sub finding">Finding a route along logging roads…</p>
        <div className="route-skeleton" aria-hidden="true"><span /><span /><span /></div>
      </>
    );
  }

  if (error || !route) {
    return (
      <>
        {head}
        <div className="finding sheet-error">
          <p className="sub">{error ?? "Couldn’t find a route."}</p>
          <button className="retry" type="button" onClick={onRetry}>Try again</button>
        </div>
      </>
    );
  }

  const roads = route.legs.filter((l) => l.kind === "road");
  const offRoad = route.legs.filter((l) => l.kind === "connector").reduce((s, l) => s + l.length_m, 0);
  const retired = roads.filter((l) => l.status === "RETIRED").reduce((s, l) => s + l.length_m, 0);

  return (
    <>
      {head}
      <p className="sub route-ends">
        <span className="dir-mark start mini" aria-hidden="true">A</span>{start.label}
        <span className="route-arrow" aria-hidden="true">→</span>
        <span className="dir-mark end mini" aria-hidden="true">B</span>{end.label}
      </p>

      <div className="stats route-stats">
        <div><strong>{fmtDistance(route.distance_m)}</strong><span>Distance</span></div>
        <div><strong>{fmtDuration(route.duration_s)}</strong><span>Est. time</span></div>
        <div><strong>{roads.length}</strong><span>{roads.length === 1 ? "Road" : "Roads"}</span></div>
      </div>

      {route.preview && (
        <p className="note preview-note">Sample route for the demo. Real routing along BC logging roads is coming soon.</p>
      )}
      {retired > 0 && (
        <p className="note warn-note">
          <Icon name="warn" size={15} />
          <span>Uses {fmtDistance(retired)} of retired roads. They may be gated, washed out or overgrown.</span>
        </p>
      )}
      {offRoad > 0 && (
        <p className="sub route-offroad">Includes {fmtDistance(offRoad)} off-road (dashed) to and from the road network.</p>
      )}

      <h3 className="steps-title">Steps</h3>
      <ol className="results legs">
        {route.legs.map((leg, i) => {
          const st = String(leg.status ?? "");
          return (
            <li key={i}>
              <button type="button" onClick={() => onFocusLeg(leg)}>
                {leg.kind === "connector" ? (
                  <span className="leg-dash" aria-hidden="true" />
                ) : (
                  <span className="dot" style={{ background: STATUS_COLORS[st] ?? OTHER_COLOR }} aria-hidden="true" />
                )}
                <span className="result-main">
                  <span className="result-name">{leg.name}</span>
                  <span className="sub">{leg.kind === "connector" ? "Off-road, on foot" : STATUS_LABELS[st] ?? "Logging road"}</span>
                </span>
                <span className="distance">{fmtDistance(leg.length_m)}</span>
              </button>
            </li>
          );
        })}
      </ol>
    </>
  );
}
