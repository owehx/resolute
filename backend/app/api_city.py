"""City twin API: real neighborhoods as 3D models, for disaster simulation.

  GET /api/city/presets            the curated cities (and which are cached)
  GET /api/city/search?q=          U.S. places by name (Open-Meteo geocoding)
  GET /api/city/model?lat=&lon=    buildings, terrain, facilities, substations for one place
  GET /api/city/model?preset=id    the same, for a preset
"""

from __future__ import annotations

import httpx
from fastapi import APIRouter, HTTPException, Query

from .data import city, citylive

router = APIRouter(prefix="/api/city", tags=["city"])


@router.get("/presets")
async def presets() -> dict:
    ready = set(city.cached_ids())
    return {"presets": [p | {"cached": p["id"] in ready} for p in city.PRESETS]}


@router.get("/search")
async def search(q: str = Query(min_length=2, max_length=80)) -> dict:
    try:
        return {"results": await city.geocode(q)}
    except httpx.HTTPError as exc:
        raise HTTPException(502, f"geocoding failed: {exc}") from exc


@router.get("/model")
async def model(lat: float | None = Query(default=None, ge=18, le=72),
                lon: float | None = Query(default=None, ge=-180, le=-60),
                preset: str | None = None, name: str = "", area: str = "") -> dict:
    if preset:
        p = city.preset(preset)
        if not p:
            raise HTTPException(404, "unknown preset")
        lat, lon, name, area = p["lat"], p["lon"], f"{p['name']}, {p['state']}", p["area"]
    if lat is None or lon is None:
        raise HTTPException(422, "give lat and lon, or a preset")
    try:
        return await city.model(round(lat, 4), round(lon, 4), name, area)
    except (httpx.HTTPError, RuntimeError) as exc:
        raise HTTPException(502, f"Could not build this city: {exc}") from exc


@router.get("/live")
async def live(lat: float = Query(ge=18, le=72), lon: float = Query(ge=-180, le=-60)) -> dict:
    """Weather and road traffic around a city twin (live where a keyless feed exists)."""
    return await citylive.live(round(lat, 4), round(lon, 4))


@router.get("/air")
async def air(lat: float = Query(ge=18, le=72), lon: float = Query(ge=-180, le=-60)) -> dict:
    """Aircraft overhead (OpenSky), in the twin's local frame."""
    return await citylive.aircraft(round(lat, 4), round(lon, 4))
