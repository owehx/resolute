"""The city, live: weather, aircraft and road traffic around a city twin. All keyless.

  Weather    Open-Meteo current conditions + today's sunrise/sunset (local time zone)
  Aircraft   OpenSky Network state vectors in a ~28 km box (rate-limited: cached 12 s,
             60 s back-off after a 429, last good answer served meanwhile)
  Traffic    LIVE where a public feed exists without a key:
               - New York City: NYC DOT real-time link speeds (Socrata i4gi-tjb9)
               - Maryland + DC: MDOT SHA CHART speed sensors, incidents, and the live text
                 of its overhead message signs
  Bikes      Capital Bikeshare GBFS (Washington): bikes and e-bikes at each dock, now
             Everywhere else the client runs a time-of-day congestion model and says so.

Positions are returned in the city twin's local frame (meters east / north of center).
"""

from __future__ import annotations

import asyncio
import math
import time
from typing import Any

import httpx

from .cache import cached
from .city import M_PER_DEG_LAT, Frame
from .sources import client

_UA = {"User-Agent": "Mozilla/5.0 (Resolute city twin; COSC 490)"}


def _f(x: Any) -> float | None:
    try:
        v = float(x)
    except (TypeError, ValueError):
        return None
    return v if math.isfinite(v) else None


# ── Weather ──────────────────────────────────────────────────────────────────

_WMO = {
    0: "Clear", 1: "Mostly clear", 2: "Partly cloudy", 3: "Overcast", 45: "Fog", 48: "Fog",
    51: "Drizzle", 53: "Drizzle", 55: "Drizzle", 56: "Freezing drizzle", 57: "Freezing drizzle",
    61: "Light rain", 63: "Rain", 65: "Heavy rain", 66: "Freezing rain", 67: "Freezing rain",
    71: "Light snow", 73: "Snow", 75: "Heavy snow", 77: "Snow grains", 80: "Showers", 81: "Showers",
    82: "Heavy showers", 85: "Snow showers", 86: "Snow showers", 95: "Thunderstorm", 96: "Thunderstorm",
    99: "Thunderstorm",
}


async def weather(lat: float, lon: float) -> dict | None:
    async def load() -> dict:
        resp = await client().get("https://api.open-meteo.com/v1/forecast", params={
            "latitude": f"{lat:.3f}", "longitude": f"{lon:.3f}", "timezone": "auto",
            "current": "temperature_2m,apparent_temperature,cloud_cover,precipitation,rain,snowfall,"
                       "wind_speed_10m,wind_direction_10m,is_day,weather_code,visibility",
            "daily": "sunrise,sunset", "forecast_days": "1",
            "temperature_unit": "fahrenheit", "wind_speed_unit": "mph",
        }, timeout=15)
        resp.raise_for_status()
        d = resp.json()
        c = d.get("current") or {}
        code = int(c.get("weather_code") or 0)
        precip = "snow" if code in (71, 73, 75, 77, 85, 86) else (
            "rain" if code in (51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82, 95, 96, 99) else None)
        return {
            "temp_f": _f(c.get("temperature_2m")), "feels_f": _f(c.get("apparent_temperature")),
            "cloud": (_f(c.get("cloud_cover")) or 0) / 100, "precip_mm": _f(c.get("precipitation")) or 0,
            "precip": precip, "wind_mph": _f(c.get("wind_speed_10m")) or 0,
            "wind_dir": _f(c.get("wind_direction_10m")) or 0, "is_day": bool(c.get("is_day")),
            "code": code, "conditions": _WMO.get(code, "—"), "visibility_m": _f(c.get("visibility")),
            "local_time": c.get("time"), "utc_offset": d.get("utc_offset_seconds", 0),
            "timezone": d.get("timezone_abbreviation") or d.get("timezone"),
            "sunrise": ((d.get("daily") or {}).get("sunrise") or [None])[0],
            "sunset": ((d.get("daily") or {}).get("sunset") or [None])[0],
            "source": "Open-Meteo",
        }

    return await cached(f"city:wx:{lat:.2f},{lon:.2f}", 300, load, None)


# ── Aircraft ─────────────────────────────────────────────────────────────────

_sky_backoff: dict[str, float] = {}
_sky_last: dict[str, dict] = {}


async def aircraft(lat: float, lon: float) -> dict:
    """Every transponder OpenSky hears in a ~28 km box around the city."""
    key = f"{lat:.2f},{lon:.2f}"
    fr = Frame(lat, lon)

    async def load() -> dict:
        if time.time() < _sky_backoff.get(key, 0):
            return _sky_last.get(key) or {"ok": False, "planes": [], "error": "rate limited"}
        dlat, dlon = 0.25, 0.25 / max(math.cos(math.radians(lat)), 0.2)
        try:
            resp = await client().get("https://opensky-network.org/api/states/all", params={
                "lamin": f"{lat - dlat:.4f}", "lomin": f"{lon - dlon:.4f}",
                "lamax": f"{lat + dlat:.4f}", "lomax": f"{lon + dlon:.4f}"}, headers=_UA, timeout=12)
        except httpx.HTTPError as exc:
            return _sky_last.get(key) or {"ok": False, "planes": [], "error": str(exc)[:120]}
        if resp.status_code == 429:
            _sky_backoff[key] = time.time() + 60
            return _sky_last.get(key) or {"ok": False, "planes": [], "error": "rate limited"}
        resp.raise_for_status()
        d = resp.json()
        planes = []
        for s in d.get("states") or []:
            plat, plon = _f(s[6]), _f(s[5])
            if plat is None or plon is None:
                continue
            x, y = fr.xy(plat, plon)
            alt = _f(s[13]) if _f(s[13]) is not None else _f(s[7])
            planes.append({
                "icao": s[0], "callsign": (s[1] or "").strip() or s[0].upper(), "country": s[2],
                "x": round(x, 1), "y": round(y, 1), "alt_m": round(alt or 0, 1), "on_ground": bool(s[8]),
                "speed_ms": round(_f(s[9]) or 0, 1), "heading": round(_f(s[10]) or 0, 1),
                "vrate": round(_f(s[11]) or 0, 2), "seen": s[4],
            })
        out = {"ok": True, "time": d.get("time"), "planes": planes, "source": "OpenSky Network"}
        _sky_last[key] = out
        return out

    return await cached(f"city:sky:{key}", 12, load, {"ok": False, "planes": []})


# ── Traffic ──────────────────────────────────────────────────────────────────

# CHART event types: 2 incident, 255 disabled vehicle, 4 special event, 1 roadwork (249 signal
# actions and 254 safety messages are dropped unless lanes are closed).
_EVENT_KIND = {2: "incident", 255: "disabled", 4: "event", 1: "roadwork", 3: "roadwork"}
_KIND_LABEL = {"incident": "Crash", "disabled": "Disabled vehicle", "event": "Special event",
               "roadwork": "Roadwork", "closure": "Lane closure"}


def _in(lat: float, lon: float, box: tuple[float, float, float, float]) -> bool:
    s, w, n, e = box
    return s <= lat <= n and w <= lon <= e


NYC_BOX = (40.48, -74.30, 40.95, -73.65)
MD_BOX = (37.85, -79.55, 39.75, -75.00)


async def _nyc(fr: Frame, radius: float) -> dict:
    async def load() -> list[dict]:
        resp = await client().get("https://data.cityofnewyork.us/resource/i4gi-tjb9.json", params={
            "$order": "data_as_of DESC", "$limit": "1500"}, timeout=20)
        resp.raise_for_status()
        latest: dict[str, dict] = {}
        for r in resp.json():
            latest.setdefault(r.get("link_id"), r)
        return list(latest.values())

    rows = await cached("city:nycdot", 120, load, [])
    links, newest = [], None
    for r in rows:
        pts = []
        for p in (r.get("link_points") or "").split():
            a = p.split(",")
            if len(a) == 2 and _f(a[0]) is not None and _f(a[1]) is not None:
                pts.append(fr.xy(float(a[0]), float(a[1])))
        if len(pts) < 2:
            continue
        near = min(math.hypot(x, y) for x, y in pts)
        speed = _f(r.get("speed"))
        if near > radius or speed is None or speed <= 0:
            continue
        newest = max(newest or "", r.get("data_as_of") or "")
        links.append({"name": (r.get("link_name") or "").strip(), "mph": round(speed, 1), "d": round(near),
                      "pts": [round(v, 1) for p in pts for v in p]})
    links.sort(key=lambda link: link["d"])
    return {"source": "NYC DOT real-time speeds", "live": bool(links), "as_of": newest, "links": links[:40]}


async def _chart(fr: Frame, radius: float) -> dict:
    async def load(kind: str) -> list[dict]:
        resp = await client().get(f"https://chartexp1.sha.maryland.gov/CHARTExportClientService/{kind}",
                                  headers=_UA, timeout=20)
        resp.raise_for_status()
        return resp.json().get("data") or []

    tss, events = await asyncio.gather(
        cached("city:chart:tss", 60, lambda: load("getTSSMapDataJSON.do"), []),
        cached("city:chart:ev", 60, lambda: load("getEventMapDataJSON.do"), []))
    sensors, newest = [], 0
    for s in tss:
        lat, lon = _f(s.get("lat")), _f(s.get("lon"))
        if lat is None or lon is None or s.get("opStatus") != "OK" and s.get("commMode") != "ONLINE":
            continue
        # Some detectors report garbage (27,000 mph): keep physically plausible readings only.
        speeds = [z.get("speed") for z in s.get("zones") or [] if 0 < (z.get("speed") or -1) <= 95]
        if not speeds:
            continue
        x, y = fr.xy(lat, lon)
        d = math.hypot(x, y)
        if d > radius:
            continue
        newest = max(newest, s.get("lastUpdateTime") or 0)
        sensors.append({"name": s.get("description") or s.get("name"), "mph": round(sum(speeds) / len(speeds), 1),
                        "x": round(x), "y": round(y), "d": round(d)})
    incidents = []
    for e in events:
        lat, lon = _f(e.get("lat")), _f(e.get("lon"))
        if lat is None or lon is None or e.get("closed"):
            continue
        closed = sum(1 for ln in e.get("lanes") or []
                     if ln.get("laneStatus") == "closed" and ln.get("laneType") == "Traffic Lane")
        kind = _EVENT_KIND.get(e.get("type"))
        if not kind and not closed:
            continue  # signal maintenance, safety messages: not something a driver meets
        x, y = fr.xy(lat, lon)
        d = math.hypot(x, y)
        if d > radius:
            continue
        where = (e.get("description") or "").split("@", 1)[-1].strip()
        incidents.append({"kind": kind or "closure", "label": _KIND_LABEL.get(kind or "closure", "Closure"),
                          "type": e.get("incidentType"), "where": where[:90], "text": (e.get("description") or "")[:120],
                          "x": round(x), "y": round(y), "d": round(d), "lanes_closed": closed,
                          "since": e.get("createTime")})
    sensors.sort(key=lambda s: s["d"])
    incidents.sort(key=lambda i: i["d"])
    return {"source": "MDOT SHA CHART sensors", "live": bool(sensors),
            "as_of": time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(newest / 1000)) + "Z" if newest else None,
            "sensors": sensors[:40], "incidents": incidents[:12]}


async def _signs(fr: Frame, radius: float) -> list[dict]:
    """CHART dynamic message signs: the live amber text drivers are reading right now."""
    async def load() -> list[dict]:
        resp = await client().get("https://chartexp1.sha.maryland.gov/CHARTExportClientService/getDMSMapDataJSON.do",
                                  headers=_UA, timeout=20)
        resp.raise_for_status()
        return resp.json().get("data") or []

    out = []
    for g in await cached("city:chart:dms", 60, load, []):
        text = " ".join((g.get("msgPlain") or "").split())
        lat, lon = _f(g.get("lat")), _f(g.get("lon"))
        if not text or lat is None or lon is None:
            continue
        x, y = fr.xy(lat, lon)
        d = math.hypot(x, y)
        if d > radius:
            continue
        lines = [ln.strip() for ln in (g.get("msgMulti") or "").replace("[nl]", "\n").split("\n")]
        lines = [_strip_multi(ln) for ln in lines]
        out.append({"where": (g.get("description") or "")[:80], "text": text[:90],
                    "lines": [ln for ln in lines if ln][:3] or [text[:30]],
                    "x": round(x), "y": round(y), "d": round(d)})
    out.sort(key=lambda g: g["d"])
    return out[:8]


def _strip_multi(s: str) -> str:
    """NTCIP MULTI markup ([pt25o0][jl3]…) → plain text."""
    out, depth = [], 0
    for ch in s:
        if ch == "[":
            depth += 1
        elif ch == "]":
            depth = max(0, depth - 1)
        elif not depth:
            out.append(ch)
    return " ".join("".join(out).split())


DC_BOX = (38.79, -77.25, 39.02, -76.90)


async def bikeshare(lat: float, lon: float, radius: float = 1600) -> dict | None:
    """Capital Bikeshare (GBFS): docks near the twin with bikes and e-bikes available now."""
    if not _in(lat, lon, DC_BOX):
        return None
    base = "https://gbfs.lyft.com/gbfs/1.1/dca-cabi/en"

    async def load(name: str) -> list[dict]:
        resp = await client().get(f"{base}/{name}.json", headers=_UA, timeout=20)
        resp.raise_for_status()
        return (resp.json().get("data") or {}).get("stations") or []

    info, status = await asyncio.gather(cached("city:cabi:info", 3600, lambda: load("station_information"), []),
                                        cached("city:cabi:status", 45, lambda: load("station_status"), []))
    st = {s["station_id"]: s for s in status}
    fr = Frame(lat, lon)
    docks = []
    for i in info:
        la, lo = _f(i.get("lat")), _f(i.get("lon"))
        if la is None or lo is None:
            continue
        x, y = fr.xy(la, lo)
        if math.hypot(x, y) > radius:
            continue
        s = st.get(i["station_id"]) or {}
        bikes = int(s.get("num_bikes_available") or 0)
        ebikes = int(s.get("num_ebikes_available") or 0)
        docks.append({"name": i.get("name"), "x": round(x), "y": round(y), "bikes": bikes, "ebikes": ebikes,
                      "docks": int(s.get("num_docks_available") or 0), "capacity": int(i.get("capacity") or 0),
                      "renting": bool(s.get("is_renting", 1))})
    return {"source": "Capital Bikeshare", "docks": docks, "bikes": sum(d["bikes"] for d in docks),
            "ebikes": sum(d["ebikes"] for d in docks)}


async def traffic(lat: float, lon: float) -> dict:
    fr = Frame(lat, lon)
    out: dict[str, Any] = {"live": False, "source": "Modeled (time of day)", "as_of": None}
    try:
        if _in(lat, lon, NYC_BOX):
            out |= await _nyc(fr, 6000)
        elif _in(lat, lon, MD_BOX):
            chart, signs = await asyncio.gather(_chart(fr, 25_000), _signs(fr, 20_000))
            out |= chart
            out["signs"] = signs
    except (httpx.HTTPError, ValueError) as exc:
        out["error"] = str(exc)[:160]
    speeds = [r["mph"] for r in out.get("links") or out.get("sensors") or []]
    # Weight nearby readings more: what the roads around the twin are doing.
    if speeds:
        rows = out.get("links") or out.get("sensors")
        w = [1 / (1 + r["d"] / 3000) for r in rows]
        out["avg_mph"] = round(sum(r["mph"] * wi for r, wi in zip(rows, w, strict=True)) / sum(w), 1)
    else:
        out["live"] = False
        if out.get("source", "").startswith(("NYC", "MDOT")):
            out["source"] = f"{out['source']} unavailable · modeled"
    return out


async def live(lat: float, lon: float) -> dict:
    wx, tr, bikes = await asyncio.gather(weather(lat, lon), traffic(lat, lon), bikeshare(lat, lon),
                                         return_exceptions=True)
    return {"weather": wx if isinstance(wx, dict) else None,
            "traffic": tr if isinstance(tr, dict) else {"live": False, "source": "Modeled (time of day)"},
            "bikes": bikes if isinstance(bikes, dict) else None,
            "at": time.time()}


__all__ = ["M_PER_DEG_LAT", "aircraft", "live", "traffic", "weather"]
