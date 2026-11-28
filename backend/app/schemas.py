"""Pydantic models (used for OpenAPI docs and query-parameter handling)."""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Literal

from pydantic import BaseModel


class HealthResponse(BaseModel):
    status: Literal["ok", "error"]
    postgis: bool


class RoadProperties(BaseModel):
    external_id: str | None = None
    road_name: str | None = None
    source_layer: str
    last_active_year: int | None = None
    status: str | None = None
    passability_tier: str
    max_slope_pct: float | None = None
    metadata_json: dict[str, Any] | None = None


class RoadFeature(BaseModel):
    type: Literal["Feature"] = "Feature"
    id: int
    geometry: dict[str, Any]
    properties: RoadProperties


class RoadFeatureCollection(BaseModel):
    type: Literal["FeatureCollection"] = "FeatureCollection"
    features: list[RoadFeature]
    # True when more roads matched than `limit` allowed; zoom in or tighten filters.
    truncated: bool = False


@dataclass(frozen=True)
class RoadFilters:
    """Validated bbox + filters shared by /roads and /roads/export."""

    min_lon: float
    min_lat: float
    max_lon: float
    max_lat: float
    min_year: int | None = None
    max_year: int | None = None
    passability_tier: tuple[str, ...] = ()
    source_layer: tuple[str, ...] = ()
    limit: int = 2000
