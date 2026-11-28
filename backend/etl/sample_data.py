"""Synthetic-but-plausible road segments around Kelowna / the Okanagan for demos and tests."""
from __future__ import annotations

import json
import math
import random
from pathlib import Path
from typing import Any

from shapely.geometry import MultiLineString, mapping

# (area name, lon, lat): rough forested areas around Kelowna. Geometry is synthetic.
AREAS: list[tuple[str, float, float]] = [
    ("Mission Creek", -119.38, 49.80),
    ("Joe Rich", -119.25, 49.85),
    ("Postill", -119.35, 49.97),
    ("Okanagan Mtn", -119.45, 49.72),
    ("Beaver Lake", -119.34, 50.07),
    ("Boucherie", -119.62, 49.85),
]
HAZARDS = [
    ("washout", "Culvert washed out; 2 m deep gully across the road"),
    ("culvert_failure", "Failed culvert, road surface collapsing"),
    ("landslide", "Debris slide covers the roadbed"),
    ("bridge_out", "Log stringer bridge rotted through"),
    ("windthrow", "Blowdown across the road for ~200 m"),
]


def _walk(rng: random.Random, lon: float, lat: float, heading: float, steps: int,
          step_m: tuple[float, float], turn_sd: float) -> list[tuple[float, float]]:
    """Random walk with gently changing heading. heading in degrees, 0 = north."""
    pts = [(lon, lat)]
    for _ in range(steps):
        heading += rng.gauss(0, turn_sd)
        d = rng.uniform(*step_m)
        lat += d * math.cos(math.radians(heading)) / 110_574
        lon += d * math.sin(math.radians(heading)) / (111_320 * math.cos(math.radians(lat)))
        pts.append((round(lon, 6), round(lat, 6)))
    return pts


def _feature(i: int, parts: list[list[tuple[float, float]]], props: dict[str, Any]) -> dict[str, Any]:
    meta = {"sample": True, "synthetic": True, **props.pop("metadata_json")}
    return {
        "type": "Feature",
        "geometry": mapping(MultiLineString(parts)),
        "properties": {"external_id": f"SAMPLE-{i:03d}", **props, "metadata_json": meta},
    }


def generate_sample_features(seed: int = 2026) -> list[dict[str, Any]]:
    """25 features: 10 historical logging spurs, 7 hazardous deactivated roads, 8 active connectors."""
    rng = random.Random(seed)
    feats: list[dict[str, Any]] = []

    def start(area: tuple[str, float, float]) -> tuple[float, float]:
        return area[1] + rng.uniform(-0.035, 0.035), area[2] + rng.uniform(-0.025, 0.025)

    # --- historical logging spurs (some with a side branch) ---------------------------------
    for n in range(1, 11):
        area = rng.choice(AREAS)
        lon, lat = start(area)
        main = _walk(rng, lon, lat, rng.uniform(0, 360), rng.randint(8, 16), (90, 200), 18)
        parts = [main]
        if rng.random() < 0.4:
            k = rng.randint(2, len(main) - 3)
            parts.append(_walk(rng, *main[k], rng.uniform(0, 360), rng.randint(4, 8), (80, 160), 20))
        tier = rng.choices(["overgrown_firebreak", "atv_foot", "unknown"], [4, 4, 2])[0]
        feats.append(_feature(len(feats) + 1, parts, {
            "road_name": f"{area[0]} Spur {n}",
            "source_layer": "historical_logging",
            "last_active_year": rng.randint(1962, 1994),
            "status": "overgrown" if tier == "overgrown_firebreak" else rng.choice(["deactivated", "unknown"]),
            "passability_tier": tier,
            "max_slope_pct": round(rng.uniform(8, 25), 1),
            "metadata_json": {"area": area[0], "era": "pre-1995 harvest"},
        }))

    # --- deactivated roads with hazards -----------------------------------------------------
    for n in range(1, 8):
        area = rng.choice(AREAS)
        lon, lat = start(area)
        parts = [_walk(rng, lon, lat, rng.uniform(0, 360), rng.randint(6, 12), (100, 180), 22)]
        hazard, note = rng.choice(HAZARDS)
        feats.append(_feature(len(feats) + 1, parts, {
            "road_name": f"{area[0]} Deactivated Rd {n}",
            "source_layer": "kml_import",
            "last_active_year": rng.randint(1999, 2016),
            "status": "deactivated",
            "passability_tier": "hazard",
            "max_slope_pct": round(rng.uniform(12, 28), 1),
            "metadata_json": {"area": area[0], "hazard": hazard, "hazard_note": note},
        }))

    # --- active connector roads -------------------------------------------------------------
    for n in range(1, 9):
        area = rng.choice(AREAS)
        lon, lat = start(area)
        parts = [_walk(rng, lon, lat, rng.uniform(0, 360), rng.randint(14, 26), (150, 320), 8)]
        feats.append(_feature(len(feats) + 1, parts, {
            "road_name": f"{area[0]} Connector {n}",
            "source_layer": "current_osm",
            "last_active_year": rng.choice([2024, 2025, 2026]),
            "status": "active",
            "passability_tier": "drivable",
            "max_slope_pct": round(rng.uniform(2, 9), 1),
            "metadata_json": {"area": area[0], "surface": rng.choice(["gravel", "gravel", "paved"])},
        }))

    return feats


def write_fixture(path: Path, features: list[dict[str, Any]]) -> None:
    """One feature per line so the committed fixture diffs cleanly."""
    path.parent.mkdir(parents=True, exist_ok=True)
    body = ",\n".join(json.dumps(f, separators=(",", ":")) for f in features)
    path.write_text('{"type":"FeatureCollection","features":[\n' + body + "\n]}\n", encoding="utf-8")