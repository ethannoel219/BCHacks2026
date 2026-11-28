from __future__ import annotations

import logging

from fastapi import APIRouter, Depends
from fastapi.responses import JSONResponse
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from ..db import get_db
from ..schemas import HealthResponse

log = logging.getLogger(__name__)
router = APIRouter(tags=["health"])


@router.get(
    "/health",
    response_model=HealthResponse,
    responses={503: {"model": HealthResponse, "description": "Database or PostGIS unavailable"}},
)
def health(db: Session = Depends(get_db)):
    """Verifies DB connectivity (`SELECT 1`) and that the PostGIS extension is usable."""
    try:
        db.execute(text("SELECT 1"))
    except SQLAlchemyError:
        log.exception("health: database unreachable")
        return JSONResponse({"status": "error", "postgis": False}, status_code=503)

    try:
        db.execute(text("SELECT PostGIS_Version()"))
    except SQLAlchemyError:
        log.exception("health: PostGIS not available")
        return JSONResponse({"status": "error", "postgis": False}, status_code=503)

    return {"status": "ok", "postgis": True}
