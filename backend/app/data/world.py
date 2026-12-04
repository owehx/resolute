"""The world beyond U.S. borders, for the Earth view. All public and keyless.

  USGS    earthquake.usgs.gov          every earthquake M4.5+ this week, and M2.5+ today
  EONET   eonet.gsfc.nasa.gov          NASA's open natural events: wildfires, volcanoes,
                                       severe storms, floods, ice, dust, drought
  ISS     api.wheretheiss.at           the International Space Station, live, and its ground track
"""

from __future__ import annotations

import time
from datetime import UTC, datetime

from .cache import cached
from .sources import _json

# ── Earthquakes, worldwide ───────────────────────────────────────────────────


async def world_quakes() -> dict:
    async def load() -> dict:
        week = await _json("https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/4.5_week.geojson")
        day = await _json("https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_day.geojson")
        seen, items = set(), []
        for f in [*day.get("features", []), *week.get("features", [])]:
            if f["id"] in seen or not f.get("geometry"):
                continue
            seen.add(f["id"])
            p, (lon, lat, depth) = f["properties"], f["geometry"]["coordinates"]
            items.append({
                "id": f["id"], "mag": round(p.get("mag") or 0, 1), "place": p.get("place") or "Unknown",
                "time": datetime.fromtimestamp(p["time"] / 1000, UTC).isoformat(),
                "lat": round(lat, 3), "lon": round(lon, 3), "depth": round(depth or 0, 1),
                "tsunami": bool(p.get("tsunami")), "alert": p.get("alert"), "felt": p.get("felt"),
                "url": p.get("url"),
            })
        items.sort(key=lambda q: q["mag"], reverse=True)
        return {"count": len(items), "max": items[0]["mag"] if items else None,
                "strong": sum(1 for q in items if q["mag"] >= 6), "items": items[:400]}

    return await cached("usgs:world", 600, load, {"count": 0, "max": None, "strong": 0, "items": []})


# ── NASA EONET ───────────────────────────────────────────────────────────────

_EONET_KIND = {
    "wildfires": "wildfire", "volcanoes": "volcano", "severeStorms": "storm", "floods": "flood",
    "seaLakeIce": "ice", "dustHaze": "dust", "drought": "drought", "landslides": "landslide",
    "snow": "snow", "tempExtremes": "heat", "earthquakes": "quake", "manmade": "manmade",
    "waterColor": "water",
}


def _centroid(geom: dict) -> tuple[float, float] | None:
    coords = geom.get("coordinates")
    if geom.get("type") == "Point" and coords:
        return coords[0], coords[1]
    if geom.get("type") == "Polygon" and coords and coords[0]:
        ring = coords[0]
        return sum(c[0] for c in ring) / len(ring), sum(c[1] for c in ring) / len(ring)
    return None


async def eonet() -> dict:
    async def load() -> dict:
        data = await _json("https://eonet.gsfc.nasa.gov/api/v3/events",
                           {"status": "open", "days": "45", "limit": "500"})
        items = []
        for ev in data.get("events", []):
            geoms = ev.get("geometry") or []
            if not geoms:
                continue
            last = geoms[-1]
            point = _centroid(last)
            if not point:
                continue
            cat = (ev.get("categories") or [{}])[0]
            track = [list(p) for g in geoms[-24:] if (p := _centroid(g))]
            items.append({
                "id": ev["id"], "title": ev.get("title") or "Event",
                "kind": _EONET_KIND.get(cat.get("id", ""), "other"), "category": cat.get("title") or "",
                "lon": round(point[0], 3), "lat": round(point[1], 3), "date": last.get("date"),
                "magnitude": last.get("magnitudeValue"), "unit": last.get("magnitudeUnit"),
                "track": track if len(track) > 1 else [],
                "source": (ev.get("sources") or [{}])[0].get("url"),
            })
        by_kind: dict[str, int] = {}
        for i in items:
            by_kind[i["kind"]] = by_kind.get(i["kind"], 0) + 1
        return {"count": len(items), "by_kind": by_kind, "items": items}

    return await cached("eonet", 1800, load, {"count": 0, "by_kind": {}, "items": []})


# ── The International Space Station ──────────────────────────────────────────

_ISS = "https://api.wheretheiss.at/v1/satellites/25544"


async def iss() -> dict | None:
    async def load() -> dict:
        d = await _json(_ISS, {"units": "kilometers"})
        return {"lat": round(d["latitude"], 4), "lon": round(d["longitude"], 4),
                "altitude_km": round(d["altitude"], 1), "velocity_kmh": round(d["velocity"]),
                "visibility": d.get("visibility"), "at": d.get("timestamp")}

    return await cached("iss", 4, load, None)


async def iss_track() -> list[list[float]]:
    """The ground track from 45 minutes ago to 95 minutes ahead (~1.5 orbits), every 3 minutes."""
    async def load() -> list[list[float]]:
        now = int(time.time())
        stamps = [now + s for s in range(-45 * 60, 95 * 60 + 1, 180)]
        out: list[list[float]] = []
        for i in range(0, len(stamps), 10):  # the API takes ten timestamps per call
            chunk = ",".join(str(s) for s in stamps[i:i + 10])
            rows = await _json(f"{_ISS}/positions", {"timestamps": chunk, "units": "kilometers"})
            out += [[round(r["longitude"], 3), round(r["latitude"], 3), r["timestamp"]] for r in rows]
        return out

    return await cached("iss:track", 600, load, [])
