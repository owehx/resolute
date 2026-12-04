"""Space — the Earth view's real imagery and the satellites above it.

  GET /api/space/textures             which imagery is cached (layer, date, size)
  GET /api/space/texture/{name}       base | night | day  (JPEG, equirectangular, NASA GIBS)
  GET /api/space/satellites?group=    stations | gps-ops | weather | starlink | military | geo  (CelesTrak OMM)
"""

from __future__ import annotations

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import FileResponse

from .data import space

router = APIRouter(prefix="/api/space")


@router.get("/textures")
async def textures() -> dict:
    return {"textures": space.textures_status(), "groups": space.GROUPS}


@router.get("/texture/{name}")
async def texture(name: str) -> FileResponse:
    if name not in space.TEXTURES:
        raise HTTPException(404, "unknown texture")
    try:
        path, meta = await space.texture(name)
    except RuntimeError as exc:
        raise HTTPException(503, str(exc)) from exc
    headers = {
        "Cache-Control": "public, max-age=3600" if name == "day" else "public, max-age=86400",
        "X-Imagery-Layer": str(meta.get("layer", "")),
        "X-Imagery-Date": str(meta.get("date") or ""),
    }
    return FileResponse(path, media_type="image/jpeg", headers=headers)


@router.get("/satellites")
async def satellites(group: str = Query("stations")) -> dict:
    if group not in space.GROUPS:
        raise HTTPException(404, "unknown group")
    return await space.satellites(group)
