"""Request body models (validated automatically by FastAPI/Pydantic)."""
from typing import Optional

from pydantic import BaseModel, Field, model_validator

 # ---------- Roads ----------

class BBox(BaseModel):
    min_lon: float = Field(ge=-180, le=180)
    min_lat: float = Field(ge=-90, le=90)
    max_lon: float = Field(ge=-180, le=180)
    max_lat: float = Field(ge=-90, le=90)

    @model_validator(mode="after")
    def check_order(self):
        if self.min_lon >= self.max_lon or self.min_lat >= self.max_lat:
            raise ValueError("bbox min values must be smaller than max values")
        return self


class NearPoint(BaseModel):
    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)
    radius_m: float = Field(gt=0, le=50_000)


class SegmentSearch(BaseModel):
    object_ids: Optional[list[int]] = Field(default=None, max_length=1000)
    bbox: Optional[BBox] = None                                           # map viewport
    near: Optional[NearPoint] = None                                      # within radius of a point
    include_geometry: bool = False                                        # add GeoJSON of the line
    limit: int = Field(default=100, ge=1, le=1000)
    offset: int = Field(default=0, ge=0)

    # ---------- Routing ----------

class LatLon(BaseModel):
    """A point in decimal degrees, WGS84 (EPSG:4326)."""
    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)


class RouteRequest(BaseModel):
    start: LatLon
    end: LatLon


class RouteResponse(BaseModel):
    found: bool
    distance_m: Optional[float] = None
    segment_ids: list[int] = Field(default_factory=list)   # OBJECTIDs of the segments used, in order
    geometry: Optional[dict] = None                        # GeoJSON LineString / MultiLineString, [lon, lat]
    message: Optional[str] = None