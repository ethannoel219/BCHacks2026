"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";

const DURATION_MS = 4600;
const MARK_SIZE = 56;
/** When the compass has finished drawing (28% of the timeline). Starting the map before this makes the animation stutter. */
export const SPLASH_SETTLE_MS = 1300;

export default function Splash() {
  const [done, setDone] = useState(false);
  const lockRef = useRef<HTMLDivElement>(null);

  // Measure where the lockup should dock so it lands on the top-bar brand at any screen size.
  useLayoutEffect(() => {
    const lock = lockRef.current;
    const target = document.getElementById("brand-mark");
    if (!lock || !target) return;
    const l = lock.getBoundingClientRect();
    const t = target.getBoundingClientRect();
    lock.style.setProperty("--dx", `${t.left - l.left}px`);
    lock.style.setProperty("--dy", `${t.top - l.top}px`);
    lock.style.setProperty("--s", `${t.height / MARK_SIZE}`);
  }, []);

  useEffect(() => {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const id = window.setTimeout(() => setDone(true), reduced ? 0 : DURATION_MS);
    return () => window.clearTimeout(id);
  }, []);

  if (done) return null;

  return (
    <div className="stage" aria-hidden="true">
      <div className="lock" ref={lockRef}>
        <svg className="mk" viewBox="0 0 56 56">
          <g fill="none" strokeWidth="5" strokeLinecap="round">
            <path className="dr d1" pathLength={100} d="M31.82 6.33 A22 22 0 0 1 49.67 24.18" stroke="#22C55E" />
            <path className="dr d2" pathLength={100} d="M49.67 31.82 A22 22 0 0 1 31.82 49.67" stroke="#FACC15" />
            <path className="dr d3" pathLength={100} d="M24.18 49.67 A22 22 0 0 1 6.33 31.82" stroke="#F97316" />
            <path className="dr d4" pathLength={100} d="M6.33 24.18 A22 22 0 0 1 24.18 6.33" stroke="#DC2626" />
          </g>
          <g className="needle">
            <path d="M28 12 L33 28 L23 28 Z" fill="#F5F5F5" />
            <path d="M28 44 L33 28 L23 28 Z" fill="#5E5E5E" />
          </g>
          <circle cx="28" cy="28" r="2.5" fill="#1F1F1F" />
        </svg>
        <div className="name">Rerouted</div>
      </div>
      <p className="tag">Search and rescue road permits</p>
    </div>
  );
}
