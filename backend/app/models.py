"""Canonical PostGIS schema for road segments from any source (CSV, KML, provincial layers...)."""
from __future__ import annotations

from typing import Any

from geoalchemy2 import Geometry
from sqlalchemy import Float, Integer, String
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

# Allowed values for `passability_tier` (the API validates filters against this list).
PASSABILITY_TIERS: tuple[str, ...] = (
    "drivable",
    "atv_foot",
    "overgrown_firebreak",
    "hazard",
    "unknown",
)
# Suggested (not enforced) values for `status`.
ROAD_STATUSES: tuple[str, ...] = ("active", "deactivated", "overgrown", "unknown")


class Base(DeclarativeBase):
    pass


class RoadSegment(Base):
    __tablename__ = "roads"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    # Original tenure / road ID from the source dataset, if it had one.
    external_id: Mapped[str | None] = mapped_column(String, nullable=True, index=True)
    road_name: Mapped[str | None] = mapped_column(String, nullable=True)
    # e.g. "historical_logging", "current_osm", "kml_import"
    source_layer: Mapped[str] = mapped_column(String, nullable=False)
    last_active_year: Mapped[int | None] = mapped_column(Integer, nullable=True, index=True)
    # e.g. "active", "deactivated", "overgrown", "unknown"
    status: Mapped[str | None] = mapped_column(String, nullable=True)
    # one of PASSABILITY_TIERS
    passability_tier: Mapped[str] = mapped_column(
        String, nullable=False, default="unknown", server_default="unknown", index=True
    )
    max_slope_pct: Mapped[float | None] = mapped_column(Float, nullable=True)
    # Extra raw attributes from the source file, so we never lose data or need a migration.
    metadata_json: Mapped[dict[str, Any] | None] = mapped_column(
        JSONB(none_as_null=True), nullable=True
    )
    # spatial_index=True -> GeoAlchemy2 emits CREATE INDEX idx_roads_geom ... USING GIST (geom)
    geom: Mapped[Any] = mapped_column(
        Geometry(geometry_type="MULTILINESTRING", srid=4326, spatial_index=True),
        nullable=False,
    )
