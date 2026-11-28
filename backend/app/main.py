import os
from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
import sqlalchemy

DATABASE_URL = os.environ.get("DATABASE_URL")
if not DATABASE_URL:
    raise RuntimeError("DATABASE_URL is not set")

engine = sqlalchemy.create_engine(DATABASE_URL)

app = FastAPI(title="Second Life Roads API")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/health")
def health():
    try:
        with engine.connect() as conn:
            postgis_version = conn.exec_driver_sql("SELECT PostGIS_Version()").scalar()
        return {"status": "ok", "postgis": postgis_version}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


@app.get("/roads")
def get_roads(
    min_lon: float = Query(...),
    min_lat: float = Query(...),
    max_lon: float = Query(...),
    max_lat: float = Query(...),
    limit: int = Query(500, ge=1, le=5000),
):
    if min_lon >= max_lon or min_lat >= max_lat:
        raise HTTPException(status_code=400, detail="Invalid bounding box")

    sql = sqlalchemy.text("""
        SELECT
            id,
            "FFID",
            "RD_SECT_ID",
            "RD_SECT_NM",
            "RD_SCT_LEN",
            "RETIRE_DT",
            "SECT_WIDTH",
            "FTRLNGTH",
            "FILE_ST_CD",
            "FIL_TP_DSC",
            "GEO_DST_CD",
            "GEO_DST_NM",
            "AWARD_DATE",
            "EXPIRY_DT",
            "CLIENT_NM",
            "LOCATION",
            "LIFE_ST_CD",
            "OBJECTID",
            ST_AsGeoJSON("GEOM")::jsonb AS geometry
        FROM public.road_segments
        WHERE "GEOM" IS NOT NULL
          AND ST_Intersects(
              "GEOM",
              ST_MakeEnvelope(:min_lon, :min_lat, :max_lon, :max_lat, 4326)
          )
        LIMIT :limit
    """)

    with engine.connect() as conn:
        rows = (
            conn.execute(
                sql,
                {
                    "min_lon": min_lon,
                    "min_lat": min_lat,
                    "max_lon": max_lon,
                    "max_lat": max_lat,
                    "limit": limit,
                },
            )
            .mappings()
            .all()
        )

    features = [
        {
            "type": "Feature",
            "id": row["id"],
            "geometry": row["geometry"],
            "properties": {
                "FFID": row["FFID"],
                "RD_SECT_ID": row["RD_SECT_ID"],
                "RD_SECT_NM": row["RD_SECT_NM"],
                "RD_SCT_LEN": float(row["RD_SCT_LEN"])
                if row["RD_SCT_LEN"] is not None
                else None,
                "RETIRE_DT": float(row["RETIRE_DT"])
                if row["RETIRE_DT"] is not None
                else None,
                "SECT_WIDTH": row["SECT_WIDTH"],
                "FTRLNGTH": float(row["FTRLNGTH"])
                if row["FTRLNGTH"] is not None
                else None,
                "FILE_ST_CD": row["FILE_ST_CD"],
                "FIL_TP_DSC": row["FIL_TP_DSC"],
                "GEO_DST_CD": row["GEO_DST_CD"],
                "GEO_DST_NM": row["GEO_DST_NM"],
                "AWARD_DATE": float(row["AWARD_DATE"])
                if row["AWARD_DATE"] is not None
                else None,
                "EXPIRY_DT": float(row["EXPIRY_DT"])
                if row["EXPIRY_DT"] is not None
                else None,
                "CLIENT_NM": row["CLIENT_NM"],
                "LOCATION": row["LOCATION"],
                "LIFE_ST_CD": row["LIFE_ST_CD"],
                "OBJECTID": row["OBJECTID"],
            },
        }
        for row in rows
    ]

    return {"type": "FeatureCollection", "features": features}
