# BCHacks2026

## File Format 

BCHacks2026/
├── README.md                  # project overview
├── compose.yml                # local Postgres/PostGIS database (Docker)
├── pyproject.toml             # root Python project settings
├── uv.lock                    # pinned Python package versions
├── pytest.ini                 # test settings
├── .env.example               # environment variable names (no real values)
├── .gitignore
├── .python-version
├── .devcontainer/             # VS Code dev container setup
│   ├── Dockerfile
│   ├── devcontainer.json
│   └── devcontainer-lock.json
├── .vscode/
│   └── settings.json
│
├── frontend/                  # Next.js app (deployed on Vercel, root = frontend)
│   ├── package.json
│   ├── package-lock.json
│   ├── next.config.ts
│   ├── tsconfig.json
│   ├── eslint.config.mjs
│   ├── .env.example           # NEXT_PUBLIC_MAPTILER_KEY, NEXT_PUBLIC_API_BASE_URL
│   ├── .gitignore
│   ├── splash-compass.html    # original splash animation mockup
│   └── src/
│       ├── app/
│       │   ├── layout.tsx     # page shell, fonts, metadata
│       │   ├── page.tsx       # renders the map + splash
│       │   ├── globals.css    # all app styles
│       │   └── favicon.ico
│       ├── components/
│       │   ├── RouteMap.tsx       # main map screen
│       │   ├── Splash.tsx         # opening animation
│       │   ├── PlaceSearch.tsx    # search bar
│       │   ├── PlaceField.tsx     # place input field
│       │   ├── DirectionsPanel.tsx
│       │   ├── RouteSheet.tsx
│       │   ├── RoadDetails.tsx    # road info sheet
│       │   └── ui.tsx             # shared icons + helpers
│       ├── hooks/
│       │   ├── useRoadsViewport.ts  # loads roads for the visible map area
│       │   └── useRouteLayer.ts     # draws a route on the map
│       └── lib/
│           ├── roads.ts       # calls backend /segments/search
│           ├── routing.ts     # calls backend routing
│           ├── reviews.ts     # road reviews
│           ├── geocoding.ts   # MapTiler place search
│           └── mapStyles.ts   # map styles + status colours
│
├── backend/                   # FastAPI API (talks to Supabase/Postgres)
│   ├── requirements.txt
│   ├── __init__.py
│   ├── app/
│   │   ├── main.py            # app entry point
│   │   ├── config.py          # reads DATABASE_URL, CORS_ORIGINS, etc.
│   │   ├── database.py        # Supabase connection pool
│   │   ├── schemas.py         # request body models
│   │   ├── quality.py
│   │   ├── pyproject.toml
│   │   ├── uv.lock
│   │   ├── README.md
│   │   ├── .gitignore
│   │   ├── .python-version
│   │   ├── __init__.py
│   │   ├── routers/
│   │   │   ├── segments.py    # POST /segments/search
│   │   │   ├── routing.py     # routing endpoints
│   │   │   ├── reviews.py     # review endpoints
│   │   │   └── __init__.py
│   │   └── src/app/__init__.py
│   ├── migrations/
│   │   └── 001_reviews.sql    # reviews table
│   └── tests/
│       ├── conftest.py
│       ├── test_api.py
│       ├── test_etl.py
│       └── __init__.py
│
├── data/
│   ├── fixtures/
│   │   └── sample_roads.geojson
│   ├── processed/
│   └── raw/
│       ├── roads/
│       └── terrain/
│
├── docs/
│   ├── api.md
│   ├── pitch.md
│   └── routing-ui.md
│
└── src/
    └── workspace/
        └── __init__.py
