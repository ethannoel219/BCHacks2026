"""FastAPI entrypoint:  uvicorn backend.app.main:app --reload  (from the repo root)."""
from __future__ import annotations

import logging

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy.exc import SQLAlchemyError

from .config import get_settings
from .routers import health, roads

log = logging.getLogger(__name__)
settings = get_settings()

app = FastAPI(
    title="Second Life Roads API",
    description="Old logging roads, served as GeoJSON for MapLibre GL JS.",
    version="0.1.0",
)

origins = settings.cors_origin_list
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"] if "*" in origins else origins,
    allow_origin_regex=settings.cors_origin_regex or None,
    allow_credentials=False,  # public read-only API; no cookies needed (and "*" forbids them)
    allow_methods=["GET", "HEAD", "OPTIONS"],
    allow_headers=["*"],
    expose_headers=["Content-Disposition"],  # lets the frontend read the export filename
)


@app.exception_handler(SQLAlchemyError)
async def database_error_handler(request: Request, exc: SQLAlchemyError) -> JSONResponse:
    log.exception("database error on %s", request.url.path)
    return JSONResponse(
        {
            "detail": "Database unavailable or not initialised. "
            "Run `python -m backend.etl.load_roads --seed-sample` to create the schema and sample data."
        },
        status_code=503,
    )


app.include_router(health.router)
app.include_router(roads.router)
