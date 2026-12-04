"""City twins: a real U.S. neighborhood as a 3D model the council can run disasters on.

  Buildings   OpenStreetMap API v0.6 `map` call (fast, one request per city), with
              building:part heights so skylines are real; Overpass mirrors as a fallback
  Infra       Overpass (substations, hospitals within a few km) — best effort
  Ground      USGS 3DEP / NED 1/3 arc-second (10 m, bare earth) via OpenTopoData; falls
              back to the Copernicus 90 m DEM via Open-Meteo, smoothed toward bare ground
              (that one is a surface model and catches some rooftops)
  Geocoding   Open-Meteo geocoding

Everything is projected to local meters around the city center (x east, y north),
cached on disk under var/cities/, and returned as compact arrays.

Population figures are ESTIMATES: floor area (footprint × floors) divided by a
per-type density. They are good for orders of magnitude, not for a census.
"""

from __future__ import annotations

import asyncio
import json
import logging
import math
import re
import time
from pathlib import Path
from typing import Any

import httpx

from ..config import ROOT
from .sources import client

log = logging.getLogger("resolute.city")

CACHE = ROOT / "var" / "cities"
VERSION = 4

HALF = 650.0            # buildings: a 1.3 km × 1.3 km box around the center
TERRAIN_HALF = 950.0    # ground mesh: a little wider than the buildings
GRID = 20               # terrain samples per side (400 points; ~100 m spacing)
TERRAIN_V = 2
INFRA_RADIUS = 2600     # substations and hospitals: within ~2.6 km

PRESETS: list[dict[str, Any]] = [
    {"id": "baltimore", "name": "Baltimore", "area": "Inner Harbor", "state": "MD", "lat": 39.2862, "lon": -76.6115,
     "blurb": "Morgan State's city. Tidal harbor; Isabel (2003) pushed a 2.4 m surge into Fells Point."},
    {"id": "dc", "name": "Washington", "area": "White House & Federal Triangle", "state": "DC", "lat": 38.8950,
     "lon": -77.0330, "blurb": "The seat of government, built on the old Tiber Creek flood plain."},
    {"id": "miami-beach", "name": "Miami Beach", "area": "South Beach", "state": "FL", "lat": 25.7800,
     "lon": -80.1320, "blurb": "Barrier island a meter or two above the sea; sunny-day flooding at king tides."},
    {"id": "new-orleans", "name": "New Orleans", "area": "French Quarter & CBD", "state": "LA", "lat": 29.9560,
     "lon": -90.0680, "blurb": "Much of the city sits below sea level behind levees."},
    {"id": "manhattan", "name": "New York", "area": "Lower Manhattan & the WTC", "state": "NY", "lat": 40.7102,
     "lon": -74.0115, "blurb": "Sandy (2012) put 4 m of water at the Battery and darkened everything below 39th St."},
    {"id": "tampa", "name": "Tampa", "area": "Downtown & Channelside", "state": "FL", "lat": 27.9470,
     "lon": -82.4570, "blurb": "Often called the most surge-exposed metro in the U.S."},
    {"id": "houston", "name": "Houston", "area": "Downtown", "state": "TX", "lat": 29.7590, "lon": -95.3660,
     "blurb": "Bayou flooding: Harvey (2017) dropped over a meter of rain."},
]

OVERPASS = (
    "https://overpass-api.de/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
)

# ── Geometry ─────────────────────────────────────────────────────────────────

M_PER_DEG_LAT = 110_540.0


def _m_per_deg_lon(lat: float) -> float:
    return 111_320.0 * math.cos(math.radians(lat))


class Frame:
    """Local tangent plane: meters east (x) and north (y) of a center point."""

    def __init__(self, lat: float, lon: float) -> None:
        self.lat, self.lon, self.kx = lat, lon, _m_per_deg_lon(lat)

    def xy(self, lat: float, lon: float) -> tuple[float, float]:
        return (lon - self.lon) * self.kx, (lat - self.lat) * M_PER_DEG_LAT

    def latlon(self, x: float, y: float) -> tuple[float, float]:
        return self.lat + y / M_PER_DEG_LAT, self.lon + x / self.kx

    def bbox(self, half: float) -> tuple[float, float, float, float]:
        s, w = self.latlon(-half, -half)
        n, e = self.latlon(half, half)
        return s, w, n, e


def _area(ring: list[tuple[float, float]]) -> float:
    """Signed area (positive when counter-clockwise)."""
    return sum(ring[i - 1][0] * ring[i][1] - ring[i][0] * ring[i - 1][1] for i in range(len(ring))) / 2


def _centroid(ring: list[tuple[float, float]]) -> tuple[float, float]:
    return sum(p[0] for p in ring) / len(ring), sum(p[1] for p in ring) / len(ring)


def _inside(pt: tuple[float, float], ring: list[tuple[float, float]]) -> bool:
    x, y, hit = pt[0], pt[1], False
    j = len(ring) - 1
    for i in range(len(ring)):
        xi, yi = ring[i]
        xj, yj = ring[j]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / ((yj - yi) or 1e-12) + xi:
            hit = not hit
        j = i
    return hit


# ── Tags → height, kind, people ──────────────────────────────────────────────

def _meters(v: str | None) -> float | None:
    if not v:
        return None
    s = v.strip().lower().replace(",", ".")
    m = re.match(r"^(-?\d+(?:\.\d+)?)\s*(m|meters?|ft|feet|')?", s)
    if not m:
        return None
    n = float(m.group(1))
    return n * 0.3048 if m.group(2) in ("ft", "feet", "'") else n


def _num(v: str | None) -> float | None:
    try:
        return float(str(v).split(";")[0]) if v not in (None, "") else None
    except ValueError:
        return None


_RESIDENTIAL = {"house", "apartments", "residential", "detached", "semidetached_house", "terrace", "dormitory",
                "bungalow", "townhouse", "condominium"}
_COMMERCIAL = {"commercial", "retail", "office", "hotel", "supermarket", "kiosk", "bank"}
_CIVIC = {"civic", "public", "government", "school", "hospital", "university", "college", "church", "cathedral",
          "chapel", "mosque", "synagogue", "temple", "fire_station", "museum", "train_station", "transportation",
          "stadium", "sports_hall", "library", "courthouse"}
_INDUSTRIAL = {"industrial", "warehouse", "manufacture", "garage", "garages", "parking", "carport", "service",
               "storage_tank", "hangar", "shed"}
_STRUCTURE = {"roof", "ship", "bridge", "canopy", "construction", "ruins", "boathouse", "kiosk"}

# Default heights (m) when OSM gives neither height nor levels.
_DEFAULT_H = {"house": 7.5, "detached": 7.5, "terrace": 9.0, "apartments": 15.0, "residential": 11.0,
              "commercial": 14.0, "retail": 7.0, "office": 24.0, "hotel": 30.0, "industrial": 9.0,
              "warehouse": 9.0, "garage": 3.2, "garages": 3.2, "roof": 5.0, "church": 18.0, "cathedral": 30.0,
              "school": 12.0, "hospital": 24.0, "university": 16.0, "stadium": 25.0, "parking": 14.0,
              "civic": 14.0, "public": 14.0, "government": 18.0, "ship": 9.0, "shed": 3.0, "canopy": 5.0}

# Square meters of floor area per person (a blend of night and day occupancy).
_DENSITY = {"residential": 45.0, "mixed": 75.0, "commercial": 55.0, "civic": 60.0, "industrial": 160.0}


def _kind(tags: dict[str, str]) -> str:
    b = tags.get("building") or tags.get("building:part") or "yes"
    if b in _RESIDENTIAL:
        return "residential"
    if b in _COMMERCIAL or tags.get("shop") or tags.get("office") or tags.get("tourism") == "hotel":
        return "commercial"
    if b in _CIVIC or tags.get("amenity") in ("school", "hospital", "university", "college", "place_of_worship",
                                              "townhall", "courthouse", "library", "fire_station", "police"):
        return "civic"
    if b in _INDUSTRIAL or tags.get("amenity") == "parking":
        return "industrial"
    if b in _STRUCTURE:
        return "structure"
    return "mixed"


def _height(tags: dict[str, str]) -> tuple[float, float, bool]:
    """(min_height, height, measured?) in meters."""
    h = _meters(tags.get("height"))
    levels = _num(tags.get("building:levels"))
    roof = _num(tags.get("roof:levels")) or 0
    measured = h is not None or levels is not None
    if h is None and levels is not None:
        h = (levels + roof * 0.5) * 3.2 + 1.0
    if h is None:
        b = tags.get("building") or tags.get("building:part") or "yes"
        h = _DEFAULT_H.get(b, 10.0)
    mh = _meters(tags.get("min_height"))
    if mh is None and _num(tags.get("building:min_level")) is not None:
        mh = (_num(tags.get("building:min_level")) or 0) * 3.2
    mh = max(0.0, mh or 0.0)
    h = max(h, mh + 1.0)
    return mh, min(h, 560.0), measured


def _people(kind: str, area: float, height: float) -> int:
    if kind == "structure":
        return 0
    floors = max(1, round(height / 3.4))
    return int(area * floors / _DENSITY.get(kind, 80.0))


# ── Facilities ───────────────────────────────────────────────────────────────

def _facility(tags: dict[str, str]) -> str | None:
    a, h = tags.get("amenity"), tags.get("healthcare")
    if a == "hospital" or h == "hospital":
        return "hospital"
    if a == "clinic" or h == "clinic":
        return "clinic"
    if a == "fire_station":
        return "fire"
    if a == "police":
        return "police"
    if a in ("school", "college", "university"):
        return "school"
    if tags.get("power") == "substation":
        return "substation"
    if (tags.get("social_facility") == "shelter" or tags.get("emergency") in ("shelter", "assembly_point")
            or (a == "shelter" and tags.get("shelter_type") in ("emergency", "basic_hut"))):
        return "shelter"
    return None


_ROADS = {"motorway": 0, "trunk": 0, "primary": 0, "secondary": 0, "tertiary": 1, "motorway_link": 1,
          "trunk_link": 1, "primary_link": 1, "secondary_link": 1, "residential": 1, "unclassified": 1,
          "living_street": 1, "pedestrian": 1}

_FAC_LABEL = {"hospital": "Hospital", "clinic": "Clinic", "fire": "Fire station", "police": "Police",
              "school": "School", "substation": "Substation", "shelter": "Shelter"}


# ── Fetching ─────────────────────────────────────────────────────────────────

async def _osm_map(fr: Frame, half: float) -> dict:
    """Everything OSM has in the box, from the main API (fast, one call). Shrinks the
    box if a dense downtown exceeds the API's node limit."""
    for _ in range(4):
        s, w, n, e = fr.bbox(half)
        url = f"https://api.openstreetmap.org/api/0.6/map.json?bbox={w:.6f},{s:.6f},{e:.6f},{n:.6f}"
        try:
            resp = await client().get(url, timeout=httpx.Timeout(90.0, connect=15.0))
        except httpx.HTTPError:
            return await _osm_overpass(fr, half)
        if resp.status_code == 400 and "nodes" in resp.text.lower():
            half *= 0.75
            continue
        if resp.status_code in (429, 509) or resp.status_code >= 500:
            # The main API throttles bulk downloads; Overpass returns the same shape.
            return await _osm_overpass(fr, half)
        resp.raise_for_status()
        data = resp.json()
        data["_half"] = half
        return data
    raise RuntimeError("OSM area too dense even at 0.3 km")


async def _osm_overpass(fr: Frame, half: float) -> dict:
    s, w, n, e = fr.bbox(half)
    b = f"{s:.6f},{w:.6f},{n:.6f},{e:.6f}"
    q = (f"[out:json][timeout:60];("
         f"way[\"building\"]({b});way[\"building:part\"]({b});relation[\"building\"]({b});"
         f"way[\"highway\"~\"^(motorway|trunk|primary|secondary|tertiary|residential|unclassified|pedestrian)$\"]({b});"
         f"nwr[\"amenity\"~\"^(hospital|clinic|school|college|university|fire_station|police|shelter)$\"]({b});"
         f"nwr[\"healthcare\"=\"hospital\"]({b});nwr[\"power\"=\"substation\"]({b});"
         f");out body;>;out skel qt;")
    data = await _overpass(q, timeout=70.0)
    data["_half"] = half
    return data


async def _overpass(query: str, timeout: float = 45.0) -> dict:
    """Try the public Overpass mirrors two at a time; first good answer wins."""
    last: Exception | None = None

    async def one(url: str) -> dict:
        resp = await client().post(url, data={"data": query}, timeout=httpx.Timeout(timeout, connect=10.0))
        resp.raise_for_status()
        if "json" not in resp.headers.get("content-type", ""):
            raise RuntimeError(f"{url} busy")
        return resp.json()

    for pair in (OVERPASS[:2], OVERPASS[2:]):
        tasks = [asyncio.create_task(one(u)) for u in pair]
        try:
            for fut in asyncio.as_completed(tasks):
                try:
                    out = await fut
                    return out
                except (httpx.HTTPError, RuntimeError, ValueError) as exc:
                    last = exc
        finally:
            for t in tasks:
                t.cancel()
    raise RuntimeError(f"all Overpass mirrors failed: {last}")


async def _elev_ned(points: list[tuple[float, float]]) -> list[float]:
    """USGS 3DEP 1/3 arc-second (≈10 m, bare earth) via the public OpenTopoData API:
    100 points per call, one call per second."""
    out: list[float | None] = []
    for i in range(0, len(points), 100):
        if i:
            await asyncio.sleep(1.1)
        chunk = points[i:i + 100]
        resp = await client().get("https://api.opentopodata.org/v1/ned10m",
                                  params={"locations": "|".join(f"{a:.5f},{b:.5f}" for a, b in chunk)}, timeout=30)
        resp.raise_for_status()
        data = resp.json()
        if data.get("status") != "OK":
            raise RuntimeError(f"opentopodata: {data.get('error') or data.get('status')}")
        out += [r.get("elevation") for r in data["results"]]
    known = [v for v in out if v is not None]
    if len(known) < len(out) * 0.6:
        raise RuntimeError("NED has no coverage here")
    fill = min(known)
    return [float(v) if v is not None else fill for v in out]


async def _elev_open_meteo(points: list[tuple[float, float]]) -> list[float]:
    """Copernicus GLO-90 via Open-Meteo. Its fair-use limit counts every point, so a
    429 means wait and try again."""
    out: list[float] = []
    for i in range(0, len(points), 100):
        chunk = points[i:i + 100]
        params = {"latitude": ",".join(f"{p[0]:.5f}" for p in chunk),
                  "longitude": ",".join(f"{p[1]:.5f}" for p in chunk)}
        for attempt in range(4):
            try:
                resp = await client().get("https://api.open-meteo.com/v1/elevation", params=params, timeout=30)
                resp.raise_for_status()
                out += [float(v) for v in resp.json()["elevation"]]
                break
            except (httpx.HTTPError, KeyError, ValueError) as exc:
                if attempt == 3:
                    raise
                limited = isinstance(exc, httpx.HTTPStatusError) and exc.response.status_code == 429
                await asyncio.sleep(15.0 * (attempt + 1) if limited else 1.5 * (attempt + 1))
    return out


async def geocode(q: str) -> list[dict]:
    resp = await client().get("https://geocoding-api.open-meteo.com/v1/search",
                              params={"name": q, "count": 10, "language": "en", "country_code": "US"}, timeout=15)
    resp.raise_for_status()
    rows = [r for r in resp.json().get("results") or [] if r.get("country_code") == "US"]
    return [{"name": r["name"], "state": r.get("admin1") or "", "lat": round(r["latitude"], 5),
             "lon": round(r["longitude"], 5), "population": r.get("population")} for r in rows[:6]]


# ── Building the model ───────────────────────────────────────────────────────

def _ring(ids: list[int], nodes: dict[int, tuple[float, float]], fr: Frame) -> list[tuple[float, float]] | None:
    pts = [fr.xy(*nodes[i]) for i in ids if i in nodes]
    if len(pts) > 1 and pts[0] == pts[-1]:
        pts = pts[:-1]
    if len(pts) < 3:
        return None
    if _area(pts) < 0:
        pts.reverse()
    return pts


def _parse(raw: dict, fr: Frame) -> dict:
    half = raw.get("_half", HALF)
    els = raw.get("elements", [])
    nodes = {e["id"]: (e["lat"], e["lon"]) for e in els if e["type"] == "node"}
    ways = {e["id"]: e for e in els if e["type"] == "way"}

    outlines: list[tuple[dict, list[tuple[float, float]]]] = []
    parts: list[tuple[dict, list[tuple[float, float]]]] = []
    for w in ways.values():
        tags = w.get("tags") or {}
        if "building" in tags and tags["building"] != "no":
            r = _ring(w["nodes"], nodes, fr)
            if r:
                outlines.append((tags, r))
        elif "building:part" in tags and tags["building:part"] != "no":
            r = _ring(w["nodes"], nodes, fr)
            if r:
                parts.append((tags, r))
    for rel in (e for e in els if e["type"] == "relation"):
        tags = rel.get("tags") or {}
        if "building" not in tags and "building:part" not in tags:
            continue
        for m in rel.get("members", []):
            if m.get("type") == "way" and m.get("role") == "outer" and m["ref"] in ways:
                wn = ways[m["ref"]]["nodes"]
                if wn and wn[0] == wn[-1]:
                    r = _ring(wn, nodes, fr)
                    if r:
                        (outlines if "building" in tags else parts).append((tags, r))

    # Keep what is in the box (by centroid).
    def in_box(r: list[tuple[float, float]]) -> bool:
        cx, cy = _centroid(r)
        return abs(cx) <= half and abs(cy) <= half

    outlines = [o for o in outlines if in_box(o[1])]
    parts = [p for p in parts if in_box(p[1])]

    # Assign each part to the outline that contains it.
    owner: list[list[int]] = [[] for _ in outlines]
    boxes = [(min(p[0] for p in r), min(p[1] for p in r), max(p[0] for p in r), max(p[1] for p in r))
             for _, r in outlines]
    orphan_parts: list[int] = []
    for pi, (_, pr) in enumerate(parts):
        c = _centroid(pr)
        hit = -1
        for bi, (x0, y0, x1, y1) in enumerate(boxes):
            if x0 <= c[0] <= x1 and y0 <= c[1] <= y1 and _inside(c, outlines[bi][1]):
                hit = bi
                break
        if hit >= 0:
            owner[hit].append(pi)
        else:
            orphan_parts.append(pi)

    buildings: list[list[Any]] = []   # [kind, height, people, name, levels, footprint, cx, cy, measured]
    shapes: list[list[Any]] = []      # [building index, min_h, h, [x0, y0, x1, y1, ...]]

    def flat(r: list[tuple[float, float]]) -> list[float]:
        return [round(v, 1) for p in r for v in p]

    def add(tags: dict, ring: list[tuple[float, float]], my_parts: list[int]) -> None:
        kind = _kind(tags)
        mh, h, measured = _height(tags)
        part_specs = [(parts[i][0], parts[i][1], *_height(parts[i][0])) for i in my_parts]
        if part_specs:
            h = max(h, *(p[3] for p in part_specs))
            measured = measured or any(p[4] for p in part_specs)
        area = abs(_area(ring))
        bi = len(buildings)
        cx, cy = _centroid(ring)
        name = tags.get("name") or tags.get("addr:housename") or ""
        levels = _num(tags.get("building:levels"))
        buildings.append([kind, round(h, 1), _people(kind, area, h), name[:60],
                          int(levels) if levels else round(h / 3.4), round(area), round(cx, 1), round(cy, 1),
                          1 if measured else 0])
        if part_specs:
            # The outline becomes a low podium; the parts carry the real massing.
            podium = min(p[2] for p in part_specs) if all(p[2] > 0 for p in part_specs) else 0.0
            if podium > 0:
                shapes.append([bi, 0.0, round(podium, 1), flat(ring)])
            for _, pr, pmh, ph, _m in part_specs:
                shapes.append([bi, round(pmh, 1), round(ph, 1), flat(pr)])
        else:
            shapes.append([bi, round(mh, 1), round(h, 1), flat(ring)])

    for i, (tags, ring) in enumerate(outlines):
        add(tags, ring, owner[i])
    for pi in orphan_parts:
        tags, ring = parts[pi]
        add(tags, ring, [])

    # Streets, for orientation: [class (0 major, 1 minor), x0, y0, x1, y1, ...].
    roads: list[list[Any]] = []
    for w in ways.values():
        cls = _ROADS.get((w.get("tags") or {}).get("highway", ""))
        if cls is None:
            continue
        pts = [fr.xy(*nodes[i]) for i in w["nodes"] if i in nodes]
        if len(pts) > 1 and any(abs(x) <= half * 1.25 and abs(y) <= half * 1.25 for x, y in pts):
            roads.append([cls] + [round(v, 1) for p in pts for v in p])

    facilities: list[list[Any]] = []
    for e in els:
        tags = e.get("tags") or {}
        kind = _facility(tags)
        if not kind:
            continue
        if e["type"] == "node":
            x, y = fr.xy(e["lat"], e["lon"])
        elif e["type"] == "way" and e["id"] in ways:
            r = _ring(e["nodes"], nodes, fr)
            if not r:
                continue
            x, y = _centroid(r)
        else:
            continue
        if abs(x) <= half * 1.02 and abs(y) <= half * 1.02:
            facilities.append([kind, tags.get("name") or _FAC_LABEL[kind], round(x, 1), round(y, 1)])
    return {"half": half, "buildings": buildings, "shapes": shapes, "facilities": facilities, "roads": roads}


def _smooth_ground(z: list[list[float]]) -> list[list[float]]:
    """A morphological opening (3×3 min, then 3×3 max) knocks rooftops out of the
    surface model, then a light blur. What is left is close to bare ground."""
    n = len(z)

    def filt(src: list[list[float]], f) -> list[list[float]]:
        return [[f(src[a][b] for a in range(max(0, i - 1), min(n, i + 2)) for b in range(max(0, j - 1), min(n, j + 2)))
                 for j in range(n)] for i in range(n)]

    opened = filt(filt(z, min), max)
    return [[round(sum(opened[a][b] for a in range(max(0, i - 1), min(n, i + 2))
                       for b in range(max(0, j - 1), min(n, j + 2)))
                   / (len(range(max(0, i - 1), min(n, i + 2))) * len(range(max(0, j - 1), min(n, j + 2)))), 2)
             for j in range(n)] for i in range(n)]


def _median_blur(z: list[list[float]]) -> list[list[float]]:
    """Bare-earth input: a 3×3 median drops the odd bridge deck or pier, then a light blur."""
    n = len(z)

    def win(i: int, j: int, src: list[list[float]]) -> list[float]:
        return [src[a][b] for a in range(max(0, i - 1), min(n, i + 2)) for b in range(max(0, j - 1), min(n, j + 2))]

    med = [[sorted(win(i, j, z))[len(win(i, j, z)) // 2] for j in range(n)] for i in range(n)]
    return [[round(0.5 * med[i][j] + 0.5 * sum(win(i, j, med)) / len(win(i, j, med)), 2) for j in range(n)]
            for i in range(n)]


async def _terrain(fr: Frame) -> dict:
    pts: list[tuple[float, float]] = []
    step = 2 * TERRAIN_HALF / (GRID - 1)
    for i in range(GRID):          # rows, south → north
        for j in range(GRID):      # cols, west → east
            pts.append(fr.latlon(-TERRAIN_HALF + j * step, -TERRAIN_HALF + i * step))
    try:
        flat = await _elev_ned(pts)
        raw = [flat[i * GRID:(i + 1) * GRID] for i in range(GRID)]
        ground, source = _median_blur(raw), "Ground: USGS 3DEP 10 m bare-earth DEM via OpenTopoData"
    except (httpx.HTTPError, RuntimeError, KeyError, ValueError) as exc:
        log.warning("NED elevation failed (%s); using Copernicus via Open-Meteo", exc)
        flat = await _elev_open_meteo(pts)
        raw = [flat[i * GRID:(i + 1) * GRID] for i in range(GRID)]
        ground, source = _smooth_ground(raw), "Ground: Copernicus 90 m DEM via Open-Meteo, smoothed"
    return {"v": TERRAIN_V, "half": TERRAIN_HALF, "n": GRID, "z": [v for row in ground for v in row],
            "raw_max": max(flat), "source": source}


def ground_at(t: dict, x: float, y: float) -> float:
    """Bilinear ground elevation at local (x, y)."""
    n, half, z = t["n"], t["half"], t["z"]
    fx = min(max((x + half) / (2 * half) * (n - 1), 0), n - 1.0001)
    fy = min(max((y + half) / (2 * half) * (n - 1), 0), n - 1.0001)
    j, i = int(fx), int(fy)
    dx, dy = fx - j, fy - i
    a, b = z[i * n + j], z[i * n + j + 1]
    c, d = z[(i + 1) * n + j], z[(i + 1) * n + j + 1]
    return (a * (1 - dx) + b * dx) * (1 - dy) + (c * (1 - dx) + d * dx) * dy


async def _infra(fr: Frame) -> dict:
    q = (f"[out:json][timeout:40];("
         f"nwr[\"power\"=\"substation\"](around:{INFRA_RADIUS},{fr.lat},{fr.lon});"
         f"nwr[\"amenity\"=\"hospital\"](around:{INFRA_RADIUS + 1400},{fr.lat},{fr.lon});"
         f"nwr[\"healthcare\"=\"hospital\"](around:{INFRA_RADIUS + 1400},{fr.lat},{fr.lon});"
         f"nwr[\"amenity\"=\"fire_station\"](around:{INFRA_RADIUS},{fr.lat},{fr.lon});"
         f");out center tags;")
    data = await _overpass(q)
    subs, hosp, fire, seen = [], [], [], set()
    for e in data.get("elements", []):
        tags = e.get("tags") or {}
        lat = e.get("lat") or (e.get("center") or {}).get("lat")
        lon = e.get("lon") or (e.get("center") or {}).get("lon")
        if lat is None or lon is None:
            continue
        x, y = fr.xy(lat, lon)
        kind = _facility(tags)
        key = (kind, round(x / 40), round(y / 40))
        if key in seen:
            continue
        seen.add(key)
        if kind == "substation":
            subs.append([tags.get("name") or "", round(x, 1), round(y, 1), tags.get("voltage") or "",
                         tags.get("operator") or ""])
        elif kind == "hospital":
            hosp.append([tags.get("name") or "Hospital", round(x, 1), round(y, 1)])
        elif kind == "fire":
            fire.append([tags.get("name") or "Fire station", round(x, 1), round(y, 1)])
    return {"ok": True, "at": time.time(), "substations": subs, "hospitals": hosp, "fire": fire}


def _synthetic_feeders(buildings: list[list[Any]], k: int = 6) -> list[list[Any]]:
    """No substation data: cluster buildings into k feeder zones (people-weighted k-means)."""
    pts = [(b[6], b[7], max(b[2], 1)) for b in buildings]
    if not pts:
        return []
    pts_sorted = sorted(pts, key=lambda p: (p[0], p[1]))
    centers = [pts_sorted[int(i * (len(pts_sorted) - 1) / max(k - 1, 1))][:2] for i in range(k)]
    for _ in range(12):
        sums = [[0.0, 0.0, 0.0] for _ in centers]
        for x, y, w in pts:
            ci = min(range(len(centers)), key=lambda c: (centers[c][0] - x) ** 2 + (centers[c][1] - y) ** 2)
            sums[ci][0] += x * w
            sums[ci][1] += y * w
            sums[ci][2] += w
        centers = [(s[0] / s[2], s[1] / s[2]) if s[2] else centers[i] for i, s in enumerate(sums)]
    return [[f"Feeder zone {chr(65 + i)} (estimated)", round(c[0], 1), round(c[1], 1), "", ""]
            for i, c in enumerate(centers)]


# ── Cache + assembly ─────────────────────────────────────────────────────────

def _key(lat: float, lon: float) -> str:
    return f"{lat:.4f}_{lon:.4f}".replace("-", "m")


def _read(path: Path) -> Any:
    try:
        return json.loads(path.read_text())
    except (OSError, ValueError):
        return None


def _write(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, separators=(",", ":")))
    tmp.replace(path)


_locks: dict[str, asyncio.Lock] = {}
_memory: dict[str, dict] = {}
_background: set[asyncio.Task] = set()


async def model(lat: float, lon: float, name: str = "", area: str = "") -> dict:
    key = _key(lat, lon)
    if key in _memory:
        return _memory[key]
    async with _locks.setdefault(key, asyncio.Lock()):
        if key in _memory:
            return _memory[key]
        started = time.monotonic()
        fr = Frame(lat, lon)
        folder = CACHE / key
        osm = _read(folder / "osm.json")
        terrain = _read(folder / "terrain.json")
        infra = _read(folder / "infra.json")
        if osm and osm.get("v") != VERSION:
            osm = None
        if terrain and terrain.get("v") != TERRAIN_V:
            terrain = None

        async def get_osm() -> dict:
            parsed = _parse(await _osm_map(fr, HALF), fr)
            parsed["v"] = VERSION
            _write(folder / "osm.json", parsed)
            return parsed

        async def get_terrain() -> dict:
            t = await _terrain(fr)
            _write(folder / "terrain.json", t)
            return t

        async def get_infra() -> dict:
            try:
                i = await _infra(fr)
            except Exception as exc:  # noqa: BLE001 — Overpass is best-effort; remember the miss
                log.warning("infra for %s failed: %s", key, exc)
                i = {"ok": False, "at": time.time(), "error": str(exc)[:200]}
            _write(folder / "infra.json", i)
            return i

        jobs: dict[str, Any] = {}
        if not osm:
            jobs["osm"] = asyncio.create_task(get_osm())
        if not terrain:
            jobs["terrain"] = asyncio.create_task(get_terrain())
        # Substations and hospitals come from Overpass, which is often overloaded. Never let
        # it hold a city hostage: wait up to 25 s on a first build, not at all on a retry,
        # and let a late answer land in the cache for the next visit.
        infra_task = None
        if not infra or (not infra.get("ok") and time.time() - infra.get("at", 0) > 1200):
            infra_task = asyncio.create_task(get_infra())
            _background.add(infra_task)
            infra_task.add_done_callback(_background.discard)
            infra_task.add_done_callback(lambda _t, k=key: _memory.pop(k, None))
        try:
            if "osm" in jobs:
                osm = await jobs["osm"]
            if "terrain" in jobs:
                terrain = await jobs["terrain"]
        finally:
            for t in jobs.values():
                t.cancel()
        if infra_task and not infra:
            try:
                infra = await asyncio.wait_for(asyncio.shield(infra_task), 25)
            except TimeoutError:
                log.info("infra for %s still loading; serving estimated feeders for now", key)

        out = assemble(fr, osm, terrain, infra or {"ok": False}, name, area)
        out["built_in"] = round(time.monotonic() - started, 1)
        _memory[key] = out
        return out


def assemble(fr: Frame, osm: dict, terrain: dict, infra: dict, name: str, area: str) -> dict:
    bl = osm["buildings"]
    ground = [round(ground_at(terrain, b[6], b[7]), 2) for b in bl]

    subs = infra.get("substations") or []
    synthetic = False
    if not subs:
        subs, synthetic = _synthetic_feeders(bl), True
    # Each building is served by its nearest substation (a Voronoi service area).
    served = [min(range(len(subs)), key=lambda s: (subs[s][1] - b[6]) ** 2 + (subs[s][2] - b[7]) ** 2) if subs else -1
              for b in bl]
    load = [0] * len(subs)
    for b, s in zip(bl, served, strict=True):
        if s >= 0:
            load[s] += b[2]

    facilities = [f + [round(ground_at(terrain, f[2], f[3]), 2)] for f in osm["facilities"]
                  if f[0] != "substation"]
    hospitals = infra.get("hospitals") or []
    have = {(round(f[2] / 60), round(f[3] / 60)) for f in facilities if f[0] == "hospital"}
    for h in hospitals:  # hospitals beyond the box still matter: nearest ER, backup power
        if (round(h[1] / 60), round(h[2] / 60)) not in have:
            facilities.append(["hospital", h[0], h[1], h[2], round(ground_at(terrain, h[1], h[2]), 2)])
    for f in infra.get("fire") or []:
        facilities.append(["fire", f[0], f[1], f[2], round(ground_at(terrain, f[1], f[2]), 2)])
    # Facility → which substation feeds it.
    fac_sub = [min(range(len(subs)), key=lambda s: (subs[s][1] - f[2]) ** 2 + (subs[s][2] - f[3]) ** 2)
               if subs else -1 for f in facilities]

    people = sum(b[2] for b in bl)
    s, w, n, e = fr.bbox(osm["half"])
    return {
        "name": name, "area": area, "center": [fr.lat, fr.lon], "half": osm["half"],
        "bbox": [round(s, 5), round(w, 5), round(n, 5), round(e, 5)],
        # building: [kind, height, people, name, floors, footprint m², cx, cy, measured?, ground, substation]
        "buildings": [b[:9] + [g, sv] for b, g, sv in zip(bl, ground, served, strict=True)],
        "shapes": osm["shapes"],
        "roads": osm.get("roads", []),
        # facility: [kind, name, x, y, ground, substation]
        "facilities": [f + [s_] for f, s_ in zip(facilities, fac_sub, strict=True)],
        # substation: [name, x, y, voltage, operator, people served]
        "substations": [sb[:5] + [load[i]] for i, sb in enumerate(subs)],
        "substations_estimated": synthetic,
        "terrain": terrain,
        "stats": {
            "buildings": len(bl), "shapes": len(osm["shapes"]), "people": people,
            "measured_heights": sum(1 for b in bl if b[8]),
            "tallest": max((b[1] for b in bl), default=0),
            "ground_min": min(terrain["z"]), "ground_max": max(terrain["z"]),
        },
        "sources": [
            "Buildings © OpenStreetMap contributors (ODbL)",
            terrain.get("source", "Open-Meteo elevation"),
            "Substations & hospitals: OpenStreetMap via Overpass" if not synthetic
            else "Substations unavailable — feeder zones estimated from building clusters",
            "People per building: floor area ÷ typical density (estimate)",
        ],
    }


def preset(pid: str) -> dict | None:
    return next((p for p in PRESETS if p["id"] == pid), None)


def cached_ids() -> list[str]:
    out = []
    for p in PRESETS:
        folder = CACHE / _key(p["lat"], p["lon"])
        if (folder / "osm.json").exists() and (folder / "terrain.json").exists():
            out.append(p["id"])
    return out


__all__ = ["PRESETS", "cached_ids", "geocode", "model", "preset"]
