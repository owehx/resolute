"""The Earth's skin and the sky above it, from real sources. All keyless.

  NASA GIBS (WMS)   gibs.earthdata.nasa.gov
      base    Blue Marble Next Generation: the cloud-free surface (land, ocean, ice)
      night   VIIRS Black Marble: city lights at night
      day     yesterday's (or the latest available) VIIRS / MODIS true-colour mosaic:
              today's real clouds, which the globe lays over the Blue Marble surface
  CelesTrak         celestrak.org   live orbital elements (OMM JSON) by satellite group

Imagery is cached on disk under var/earth/ (base and night for 30 days, daily for 12 hours);
orbital elements for 2 hours. A slow or failing source serves the last good copy.
"""

from __future__ import annotations

import asyncio
import json
import logging
import time
from datetime import UTC, datetime, timedelta
from pathlib import Path

import httpx

from ..config import ROOT, settings

log = logging.getLogger("resolute.space")

CACHE = ROOT / "var" / "earth"
GIBS = "https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi"

# name → (layers to try in order, needs a date?, width, max age seconds)
TEXTURES: dict[str, tuple[tuple[str, ...], bool, int, int]] = {
    "base": (("BlueMarble_NextGeneration",), False, 8192, 30 * 86400),
    "night": (("VIIRS_Black_Marble", "VIIRS_CityLights_2012"), False, 8192, 30 * 86400),
    "day": (("VIIRS_NOAA20_CorrectedReflectance_TrueColor", "MODIS_Aqua_CorrectedReflectance_TrueColor",
             "MODIS_Terra_CorrectedReflectance_TrueColor", "VIIRS_SNPP_CorrectedReflectance_TrueColor"),
            True, 4096, 12 * 3600),
}

GROUPS = {
    "stations": "Stations", "gps-ops": "GPS", "weather": "Weather", "starlink": "Starlink",
    "military": "Military", "geo": "Geostationary",
}

_locks: dict[str, asyncio.Lock] = {}


def _client(timeout: float = 120) -> httpx.AsyncClient:
    return httpx.AsyncClient(timeout=httpx.Timeout(timeout, connect=15),
                             headers={"User-Agent": settings.user_agent}, follow_redirects=True)


async def _wms(layer: str, width: int, day: str | None) -> bytes:
    params = {"SERVICE": "WMS", "REQUEST": "GetMap", "VERSION": "1.1.1", "LAYERS": layer, "SRS": "EPSG:4326",
              "BBOX": "-180,-90,180,90", "WIDTH": str(width), "HEIGHT": str(width // 2), "FORMAT": "image/jpeg"}
    if day:
        params["TIME"] = day
    async with _client() as c:
        r = await c.get(GIBS, params=params)
    if r.status_code != 200 or not r.headers.get("content-type", "").startswith("image/"):
        raise RuntimeError(f"GIBS {layer} {day or ''}: HTTP {r.status_code} {r.text[:120]!r}")
    return r.content


def _meta_path(name: str) -> Path:
    return CACHE / f"{name}.json"


def texture_meta(name: str) -> dict | None:
    p = _meta_path(name)
    try:
        return json.loads(p.read_text())
    except (OSError, ValueError):
        return None


async def texture(name: str) -> tuple[Path, dict]:
    """The cached image for one texture, fetching (or refreshing) it if needed."""
    if name not in TEXTURES:
        raise KeyError(name)
    layers, dated, width, max_age = TEXTURES[name]
    CACHE.mkdir(parents=True, exist_ok=True)
    img, meta = CACHE / f"{name}.jpg", texture_meta(name)
    fresh = img.exists() and meta and time.time() - meta.get("fetched", 0) < max_age
    if fresh:
        return img, meta  # type: ignore[return-value]
    lock = _locks.setdefault(name, asyncio.Lock())
    async with lock:
        meta = texture_meta(name)
        if img.exists() and meta and time.time() - meta.get("fetched", 0) < max_age:
            return img, meta
        # A full-day mosaic is complete only once the day is over everywhere: try yesterday,
        # then the day before. A nearly empty image means that layer hasn't been processed.
        days = [(datetime.now(UTC) - timedelta(days=d)).strftime("%Y-%m-%d") for d in (1, 2, 3)] if dated else [None]
        floor = (width * width // 2) // 40  # a real mosaic is ~1.9 MB at 4096; a blank one is a few dozen KB
        for day in days:
            for layer in layers:
                try:
                    data = await _wms(layer, width, day)
                except (httpx.HTTPError, RuntimeError) as exc:
                    log.warning("texture %s: %s", name, exc)
                    continue
                if len(data) < floor:
                    continue
                tmp = img.with_suffix(".tmp")
                tmp.write_bytes(data)
                tmp.replace(img)
                meta = {"name": name, "layer": layer, "date": day, "width": width, "bytes": len(data),
                        "fetched": time.time(), "source": "NASA GIBS"}
                _meta_path(name).write_text(json.dumps(meta))
                return img, meta
        if img.exists() and meta:
            return img, meta  # stale beats nothing
        raise RuntimeError(f"No imagery available for {name}")


def textures_status() -> dict:
    out = {}
    for name in TEXTURES:
        m = texture_meta(name)
        out[name] = {k: m[k] for k in ("layer", "date", "width", "fetched") if k in m} if m else None
    return out


# ── Satellites ───────────────────────────────────────────────────────────────

_KEEP = ("OBJECT_NAME", "OBJECT_ID", "EPOCH", "MEAN_MOTION", "ECCENTRICITY", "INCLINATION", "RA_OF_ASC_NODE",
         "ARG_OF_PERICENTER", "MEAN_ANOMALY", "EPHEMERIS_TYPE", "CLASSIFICATION_TYPE", "NORAD_CAT_ID",
         "ELEMENT_SET_NO", "REV_AT_EPOCH", "BSTAR", "MEAN_MOTION_DOT", "MEAN_MOTION_DDOT")


async def satellites(group: str) -> dict:
    """Orbital elements (OMM) for one CelesTrak group, cached 2 hours on disk."""
    if group not in GROUPS:
        raise KeyError(group)
    CACHE.mkdir(parents=True, exist_ok=True)
    path = CACHE / f"sat_{group}.json"
    try:
        cached = json.loads(path.read_text())
    except (OSError, ValueError):
        cached = None
    if cached and time.time() - cached.get("fetched", 0) < 2 * 3600:
        return cached
    lock = _locks.setdefault(f"sat:{group}", asyncio.Lock())
    async with lock:
        try:
            cached = json.loads(path.read_text())
        except (OSError, ValueError):
            cached = None
        if cached and time.time() - cached.get("fetched", 0) < 2 * 3600:
            return cached
        try:
            async with _client(60) as c:
                r = await c.get("https://celestrak.org/NORAD/elements/gp.php", params={"GROUP": group, "FORMAT": "json"})
            r.raise_for_status()
            rows = r.json()
            if not isinstance(rows, list) or not rows:
                raise RuntimeError(f"CelesTrak {group}: empty")
        except (httpx.HTTPError, ValueError, RuntimeError) as exc:
            log.warning("satellites %s: %s", group, exc)
            if cached:
                return cached
            return {"group": group, "label": GROUPS[group], "count": 0, "items": [], "fetched": None,
                    "error": str(exc)[:200]}
        items = [{k: o[k] for k in _KEEP if k in o} for o in rows]
        out = {"group": group, "label": GROUPS[group], "count": len(items), "items": items,
               "fetched": time.time(), "source": "CelesTrak"}
        path.write_text(json.dumps(out, separators=(",", ":")))
        return out
