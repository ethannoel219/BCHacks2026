"""Load road datasets into PostGIS.

Run from the repo root:

    python -m backend.etl.load_roads --seed-sample
    python -m backend.etl.load_roads data/raw/old_roads.gpkg --source-layer historical_logging --replace
    python -m backend.etl.load_roads roads.csv --csv-geometry-column wkt --source-crs EPSG:3005

Every run first ensures `CREATE EXTENSION IF NOT EXISTS postgis` and that the `roads` table exists.
"""
from __future__ import annotations

import argparse
import logging
import sys
from pathlib import Path
from typing import Any

import geopandas as gpd
import pandas as pd
import pyogrio
import shapely
from geoalchemy2.shape import from_shape
from sqlalchemy import delete, text
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session

from ..app.config import REPO_ROOT
from ..app.models import Base, RoadSegment
from .normalize import TARGET_CRS, build_records, map_columns, prepare_geometries
from .sample_data import generate_sample_features, write_fixture

log = logging.getLogger("load_roads")

SUPPORTED_EXTENSIONS = {".geojson", ".json", ".gpkg", ".kml", ".csv"}
CSV_GEOMETRY_CANDIDATES = ("wkt", "geometry", "geom", "the_geom", "wkt_geom", "shape", "geometry_wkt")
DEFAULT_FIXTURE = REPO_ROOT / "data" / "fixtures" / "sample_roads.geojson"
BATCH_SIZE = 1000


# --------------------------------------------------------------------------- schema
def ensure_schema(engine: Engine) -> None:
    """Enable PostGIS and create `roads` (+ its GIST/btree indexes) if missing. Idempotent."""
    with engine.begin() as conn:
        conn.execute(text("CREATE EXTENSION IF NOT EXISTS postgis"))
    Base.metadata.create_all(engine, tables=[RoadSegment.__table__])


# --------------------------------------------------------------------------- reading
def _strip_ewkt(value: Any) -> str | None:
    if not isinstance(value, str) or not value.strip():
        return None
    value = value.strip()
    return value.split(";", 1)[1] if value.upper().startswith("SRID=") else value


def read_csv(path: Path, geometry_column: str | None, source_crs: str | None) -> gpd.GeoDataFrame:
    # Read ID-like columns as text so tenure IDs such as "0042" keep their leading zeros.
    header = list(pd.read_csv(path, nrows=0).columns)
    id_col = map_columns(header).get("external_id")
    df = pd.read_csv(path, dtype={id_col: str} if id_col else None)
    if geometry_column is None:
        by_lower = {c.lower(): c for c in df.columns}
        geometry_column = next((by_lower[c] for c in CSV_GEOMETRY_CANDIDATES if c in by_lower), None)
        if geometry_column is None:
            raise SystemExit(
                f"{path.name}: no WKT geometry column found (looked for {', '.join(CSV_GEOMETRY_CANDIDATES)}). "
                "Pass --csv-geometry-column."
            )
    elif geometry_column not in df.columns:
        raise SystemExit(f"{path.name}: column {geometry_column!r} not found. Columns: {list(df.columns)}")

    wkt = df[geometry_column].map(_strip_ewkt).astype(object)
    geoms = shapely.from_wkt(wkt.to_numpy(), on_invalid="ignore")
    gdf = gpd.GeoDataFrame(df.drop(columns=[geometry_column]), geometry=geoms, crs=source_crs or TARGET_CRS)
    return gdf


def read_vector(path: Path, layer: str | None) -> gpd.GeoDataFrame:
    """GeoJSON / GPKG / KML. With no --layer-name, every layer in the file is read and combined."""
    if layer is not None:
        return gpd.read_file(path, layer=layer)

    names = [str(n) for n in pyogrio.list_layers(path)[:, 0]]
    frames: list[gpd.GeoDataFrame] = []
    for name in names:
        part = gpd.read_file(path, layer=name)
        if not isinstance(part, gpd.GeoDataFrame) or part.geometry.isna().all():
            continue  # attribute-only tables, e.g. gpkg layer_styles
        if len(names) > 1:
            part["source_file_layer"] = name  # keep which KML folder / GPKG layer it came from
        frames.append(part)
    if not frames:
        raise SystemExit(f"{path.name}: no layers with geometry found (layers: {names})")
    if len(frames) == 1:
        return frames[0]
    crs = frames[0].crs
    return gpd.GeoDataFrame(pd.concat(frames, ignore_index=True), crs=crs)


def read_source(path: Path, *, layer: str | None = None, csv_geometry_column: str | None = None,
                source_crs: str | None = None) -> gpd.GeoDataFrame:
    ext = path.suffix.lower()
    if ext not in SUPPORTED_EXTENSIONS:
        raise SystemExit(f"{path.name}: unsupported file type {ext!r}. Supported: {sorted(SUPPORTED_EXTENSIONS)}")
    if not path.exists():
        raise SystemExit(f"{path}: file not found")
    if ext == ".csv":
        return read_csv(path, csv_geometry_column, source_crs)
    return read_vector(path, layer)


# --------------------------------------------------------------------------- loading
def load_file(engine: Engine, path: Path, *, source_layer: str | None = None, layer: str | None = None,
              csv_geometry_column: str | None = None, source_crs: str | None = None,
              default_tier: str | None = None, replace: bool = False,
              replace_samples: bool = False) -> int:
    gdf = read_source(path, layer=layer, csv_geometry_column=csv_geometry_column, source_crs=source_crs)
    total = len(gdf)
    if gdf.crs is None:
        log.warning("%s: no CRS in file, assuming %s (use --source-crs to override)", path.name, source_crs or TARGET_CRS)
    gdf = prepare_geometries(gdf, assume_crs=source_crs)
    if gdf.empty:
        raise SystemExit(f"{path.name}: none of the {total} features is a usable line geometry")
    if len(gdf) < total:
        log.warning("%s: skipped %d of %d features (not lines / empty / invalid)", path.name, total - len(gdf), total)

    default_layer = f"{path.suffix.lower().lstrip('.')}_import"  # e.g. kml_import, csv_import
    records = build_records(gdf, source_layer=source_layer, default_source_layer=default_layer,
                            default_tier=default_tier)

    with Session(engine) as session, session.begin():
        if replace_samples:
            session.execute(delete(RoadSegment).where(RoadSegment.metadata_json["sample"].astext == "true"))
        if replace:
            layers = sorted({r["source_layer"] for r in records})
            removed = session.execute(delete(RoadSegment).where(RoadSegment.source_layer.in_(layers))).rowcount
            log.info("--replace: removed %d existing rows from source_layer(s) %s", removed, layers)
        for i in range(0, len(records), BATCH_SIZE):
            batch = [{**r, "geom": from_shape(r["geom"], srid=4326)} for r in records[i:i + BATCH_SIZE]]
            session.execute(RoadSegment.__table__.insert(), batch)
    return len(records)


def seed_sample(engine: Engine, fixture_path: Path = DEFAULT_FIXTURE) -> int:
    """Generate ~25 synthetic roads, save them as a GeoJSON fixture, and load that file.

    Loading the fixture (rather than the in-memory objects) keeps the seed path identical to a real
    import. Re-running replaces the previous sample rows, so it is safe to repeat.
    """
    features = generate_sample_features()
    write_fixture(fixture_path, features)
    log.info("wrote %d sample features to %s", len(features), fixture_path)
    return load_file(engine, fixture_path, replace_samples=True)


# --------------------------------------------------------------------------- CLI
def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog="python -m backend.etl.load_roads",
        description="Create the PostGIS schema and load road data (GeoJSON, GPKG, KML, or CSV with WKT).",
    )
    p.add_argument("paths", nargs="*", type=Path, help="files to load (.geojson .gpkg .kml .csv)")
    p.add_argument("--seed-sample", action="store_true",
                   help=f"insert ~25 synthetic Kelowna-area roads and write {DEFAULT_FIXTURE.relative_to(REPO_ROOT)}")
    p.add_argument("--fixture-path", type=Path, default=DEFAULT_FIXTURE, help="where --seed-sample writes its GeoJSON")
    p.add_argument("--source-layer", help="value for source_layer on every loaded row "
                   "(default: the file's own column if it has one, else '<ext>_import')")
    p.add_argument("--default-tier", help="passability_tier for rows whose file has no such column")
    p.add_argument("--replace", action="store_true",
                   help="delete existing rows with the same source_layer before inserting (makes re-runs idempotent)")
    p.add_argument("--layer-name", help="read only this layer of a GPKG/KML (default: all layers)")
    p.add_argument("--csv-geometry-column", help="CSV column holding WKT (default: auto-detect wkt/geometry/geom/...)")
    p.add_argument("--source-crs", help="CRS of the input if the file doesn't declare one, e.g. EPSG:3005 (BC Albers)")
    p.add_argument("--database-url", help="override DATABASE_URL from .env")
    return p


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")

    if args.database_url:
        from ..app.database import make_engine
        engine = make_engine(args.database_url)
    else:
        from ..app.database import engine

    ensure_schema(engine)
    log.info("PostGIS extension and `roads` table are ready")

    loaded = 0
    if args.seed_sample:
        n = seed_sample(engine, args.fixture_path)
        log.info("seeded %d sample roads", n)
        loaded += n
    for path in args.paths:
        n = load_file(engine, path, source_layer=args.source_layer, layer=args.layer_name,
                      csv_geometry_column=args.csv_geometry_column, source_crs=args.source_crs,
                      default_tier=args.default_tier, replace=args.replace)
        log.info("loaded %d roads from %s", n, path)
        loaded += n

    with engine.connect() as conn:
        total = conn.execute(text("SELECT count(*) FROM roads")).scalar()
    log.info("done: %d rows loaded this run, %d rows in `roads`", loaded, total)
    return 0


if __name__ == "__main__":
    sys.exit(main())
