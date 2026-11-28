export default function Home() {
  return (
    <div className="phone">
      <div className="main">
        <svg className="map" viewBox="0 0 390 844" aria-hidden="true">
          <rect width="390" height="844" fill="#191919" />
          <g fill="#1C211D">
            <path d="M-10 120 C 60 100, 120 150, 110 230 C 100 300, 20 320, -10 300 Z" />
            <path d="M250 400 C 320 380, 400 420, 400 520 L400 620 C 340 640, 260 600, 250 520 Z" />
            <path d="M150 600 C 220 580, 260 640, 240 720 L120 760 C 90 700, 100 620, 150 600 Z" />
          </g>
          <path d="M230 110 C 280 90, 340 110, 350 150 C 360 190, 310 200, 270 185 C 230 170, 200 130, 230 110 Z" fill="#1A2128" />
          <g fill="none" stroke="#252525" strokeWidth="1.2">
            <path d="M-10 470 C 80 440, 160 480, 240 450 S 360 420, 400 440" />
            <path d="M-10 500 C 90 470, 170 510, 250 480 S 360 455, 400 470" />
            <path d="M-10 660 C 70 640, 150 680, 230 650 S 350 630, 400 650" />
            <path d="M-10 690 C 80 672, 160 708, 240 680 S 350 662, 400 680" />
            <path d="M-10 200 C 60 190, 140 230, 200 200 S 330 180, 400 210" />
            <path d="M-10 170 C 70 160, 140 200, 210 170" />
          </g>
          <path d="M350 150 C 340 230, 300 280, 320 360 S 360 470, 330 560 S 300 700, 340 860" fill="none" stroke="#1F2D38" strokeWidth="5" strokeLinecap="round" />
          <g fill="none" stroke="#333333" strokeWidth="4" strokeLinecap="round">
            <path d="M96 500 L84 860" />
            <path d="M-10 250 C 80 244, 160 236, 210 236" />
            <path d="M300 200 L326 -10" />
            <path d="M210 236 C 240 300, 250 420, 236 620" />
            <path d="M60 -10 C 80 120, 50 240, 92 352" />
            <path d="M92 352 C 94 420, 96 460, 96 500" />
          </g>
          <path d="M-10 382 L400 298" fill="none" stroke="#404040" strokeWidth="8" strokeLinecap="round" />
          <circle cx="172" cy="452" r="36" fill="rgba(249,115,22,.14)" stroke="#F97316" strokeWidth="1.5" strokeDasharray="4 4" />
          <path d="M172 440 C 177 446, 181 450, 180 456 C 179 461, 176 464, 172 464 C 168 464, 165 461, 164 456 C 163 451, 167 448, 169 446 C 169 450, 171 452, 172 452 C 174 448, 173 444, 172 440 Z" fill="#F97316" />
          <path d="M150 349 L270 325" fill="none" stroke="#191919" strokeWidth="10" />
          <path d="M150 349 L270 325" fill="none" stroke="#DC2626" strokeWidth="4" strokeDasharray="6 6" strokeLinecap="round" />
          <text x="318" y="304" fill="#8A8A8A" fontFamily="Inter, sans-serif" fontSize="10" fontWeight="500" transform="rotate(-11.6 318 304)">Hwy 6</text>
          <g transform="translate(210 337)">
            <circle r="9" fill="#DC2626" stroke="#191919" strokeWidth="3" />
            <path d="M-3.5 -3.5 L3.5 3.5 M3.5 -3.5 L-3.5 3.5" stroke="#FFFFFF" strokeWidth="2" strokeLinecap="round" />
          </g>
          <g transform="translate(60 248)">
            <rect x="-9" y="-9" width="18" height="18" rx="4" fill="#FACC15" stroke="#191919" strokeWidth="2" />
            <path d="M-3 4 V-4 H1 A2.6 2.6 0 0 1 1 1.2 H-3" fill="none" stroke="#191919" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </g>
          <path d="M96 500 C 96 440, 70 400, 92 352 S 150 250, 210 236 S 280 230, 300 200" fill="none" stroke="rgba(34,197,94,.26)" strokeWidth="14" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M96 500 C 96 440, 70 400, 92 352 S 150 250, 210 236 S 280 230, 300 200" fill="none" stroke="#22C55E" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx="96" cy="500" r="16" fill="rgba(245,245,245,.14)" />
          <circle cx="96" cy="500" r="8" fill="#F5F5F5" stroke="#191919" strokeWidth="3" />
          <g transform="translate(300 200)">
            <path d="M0 0 C -6 -8, -11 -14, -11 -22 A11 11 0 1 1 11 -22 C 11 -14, 6 -8, 0 0 Z" fill="#22C55E" stroke="#191919" strokeWidth="2" />
            <circle cy="-22" r="4" fill="#191919" />
          </g>
        </svg>

        <div className="topbar">
          <button className="iconBtn" type="button" aria-label="Profile">
            <span className="avatar">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#D4D4D4" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="12" cy="8" r="4" />
                <path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6" />
              </svg>
            </span>
          </button>
        </div>
        <label className="search">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#8F8F8F" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <circle cx="11" cy="11" r="7" />
            <path d="M20 20l-3.5-3.5" />
          </svg>
          <input type="search" placeholder="Search roads, permits, gates" aria-label="Search roads, permits, gates" />
        </label>
        <div className="controls">
          <div className="ctlGroup">
            <button className="ctl" type="button" aria-label="Zoom in">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
            </button>
            <button className="ctl" type="button" aria-label="Zoom out">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M5 12h14" /></svg>
            </button>
          </div>
          <div className="ctlGroup">
            <button className="ctl" type="button" aria-label="Center on my location">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 11l18-8-8 18-2-8z" /></svg>
            </button>
          </div>
        </div>

        <section className="sheet" aria-label="Active route">
          <div className="handle" />
          <div className="pills">
            <span className="pill green">Reroute active</span>
            <span className="pill red">1 road retired</span>
            <span className="pill orange">Fire danger high</span>
          </div>
          <h2>Route 7 · Upper Slocan FSR</h2>
          <p>6.2 km · 14 min · Permit valid until 18:00</p>
          <button className="cta" type="button">Start route</button>
        </section>

        <nav className="tabs" aria-label="Main">
          <button className="tab on" type="button" aria-current="page">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 4L3 6v14l6-2 6 2 6-2V4l-6 2z" /><path d="M9 4v14M15 6v14" /></svg>
            Map
          </button>
          <button className="tab" type="button">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="5" y="3" width="14" height="18" rx="2" /><path d="M9 8h6M9 12h6M9 16h3" /></svg>
            Permits
          </button>
          <button className="tab" type="button">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c1-3.5 3.5-5 6.5-5s5.5 1.5 6.5 5" /><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 15c2 .6 3.2 2.2 3.8 5" /></svg>
            Team
          </button>
          <button className="tab" type="button">
            <span className="badge" />
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 9a6 6 0 0 1 12 0c0 6 2.5 7.5 2.5 7.5h-17S6 15 6 9z" /><path d="M10 20a2 2 0 0 0 4 0" /></svg>
            Alerts
          </button>
        </nav>
      </div>

      <div className="stage">
        <div className="lockWrap">
          <div className="lock">
            <svg className="mk" viewBox="0 0 56 56" aria-hidden="true">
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
        </div>
        <p className="tag">Search and rescue road permits</p>
      </div>
    </div>
  );
}
