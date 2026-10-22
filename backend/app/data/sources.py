"""Live U.S. government and news feeds. All are public and keyless.

  NWS        api.weather.gov            active weather alerts by state
  FEMA       fema.gov OpenFEMA          disaster declarations
  USGS       earthquake.usgs.gov        earthquakes (M2.5+, past day)
  Treasury   fiscaldata.treasury.gov    national debt to the penny
  BLS        api.bls.gov                unemployment rate, CPI
  FedReg     federalregister.gov        executive orders
  News       Google News RSS            political news by desk
"""

from __future__ import annotations

import asyncio
import email.utils
import os
import re
import xml.etree.ElementTree as ET
from collections import Counter
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx

from ..config import settings
from .cache import cached
from .states import NAME_TO_ABBR, STATES

_client: httpx.AsyncClient | None = None


def client() -> httpx.AsyncClient:
    global _client
    if _client is None:
        _client = httpx.AsyncClient(
            timeout=httpx.Timeout(20.0, connect=10.0),
            headers={"User-Agent": settings.user_agent, "Accept": "application/json"},
            follow_redirects=True,
        )
    return _client


async def _json(url: str, params: dict | None = None) -> Any:
    resp = await client().get(url, params=params)
    resp.raise_for_status()
    return resp.json()


# ── Weather alerts ───────────────────────────────────────────────────────────

_SEVERITY_RANK = {"Extreme": 4, "Severe": 3, "Moderate": 2, "Minor": 1, "Unknown": 0}


async def weather_alerts() -> dict:
    async def load() -> dict:
        data = await _json("https://api.weather.gov/alerts/active",
                           {"status": "actual", "message_type": "alert"})
        alerts, by_state = [], Counter()
        worst: dict[str, int] = {}
        for feat in data.get("features", []):
            p = feat["properties"]
            codes = (p.get("geocode") or {}).get("UGC") or []
            states = sorted({c[:2] for c in codes if c[:2] in STATES})
            rank = _SEVERITY_RANK.get(p.get("severity") or "Unknown", 0)
            for st in states:
                by_state[st] += 1
                worst[st] = max(worst.get(st, 0), rank)
            alerts.append({
                "id": p.get("id"),
                "event": p.get("event"),
                "severity": p.get("severity"),
                "urgency": p.get("urgency"),
                "headline": p.get("headline"),
                "area": p.get("areaDesc"),
                "states": states,
                "sent": p.get("sent"),
                "expires": p.get("expires"),
                "rank": rank,
            })
        alerts.sort(key=lambda a: (a["rank"], a["sent"] or ""), reverse=True)
        return {
            "total": len(alerts),
            "severe": sum(1 for a in alerts if a["rank"] >= 3),
            "by_state": dict(by_state),
            "worst_by_state": worst,
            "events": Counter(a["event"] for a in alerts).most_common(8),
            "alerts": alerts[:400],
        }

    return await cached("nws", 300, load, {"total": 0, "severe": 0, "by_state": {},
                                           "worst_by_state": {}, "events": [], "alerts": []})


# ── FEMA disaster declarations ───────────────────────────────────────────────

async def fema_declarations() -> dict:
    async def load() -> dict:
        since = (datetime.now(UTC) - timedelta(days=120)).strftime("%Y-%m-%dT00:00:00.000Z")
        data = await _json(
            "https://www.fema.gov/api/open/v2/DisasterDeclarationsSummaries",
            {"$filter": f"declarationDate ge '{since}'", "$orderby": "declarationDate desc",
             "$top": "1000"},
        )
        seen: dict[int, dict] = {}
        for row in data.get("DisasterDeclarationsSummaries", []):
            num = row.get("disasterNumber")
            if num in seen:
                seen[num]["areas"] += 1
                continue
            seen[num] = {
                "number": num,
                "state": row.get("state"),
                "type": row.get("declarationType"),
                "incident": row.get("incidentType"),
                "title": (row.get("declarationTitle") or "").title(),
                "date": (row.get("declarationDate") or "")[:10],
                "areas": 1,
            }
        items = sorted(seen.values(), key=lambda d: d["date"], reverse=True)
        thirty = (datetime.now(UTC) - timedelta(days=30)).strftime("%Y-%m-%d")
        return {
            "items": items,
            "last_30d": sum(1 for d in items if d["date"] >= thirty),
            "by_state": dict(Counter(d["state"] for d in items)),
        }

    return await cached("fema", 1800, load, {"items": [], "last_30d": 0, "by_state": {}})


# ── Earthquakes ──────────────────────────────────────────────────────────────

def _quake_state(place: str) -> str | None:
    tail = place.rsplit(",", 1)[-1].strip().lower()
    if tail.upper() in STATES:
        return tail.upper()
    return NAME_TO_ABBR.get(tail)


async def earthquakes() -> dict:
    async def load() -> dict:
        data = await _json("https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_day.geojson")
        quakes = []
        for f in data.get("features", []):
            p, (lon, lat, depth) = f["properties"], f["geometry"]["coordinates"]
            st = _quake_state(p.get("place") or "")
            if not st:
                continue
            quakes.append({
                "id": f["id"], "mag": p.get("mag"), "place": p.get("place"),
                "time": datetime.fromtimestamp(p["time"] / 1000, UTC).isoformat(),
                "lon": lon, "lat": lat, "depth": depth, "state": st, "url": p.get("url"),
            })
        quakes.sort(key=lambda q: q["mag"] or 0, reverse=True)
        return {"count": len(quakes), "max": quakes[0]["mag"] if quakes else None, "items": quakes}

    return await cached("usgs", 300, load, {"count": 0, "max": None, "items": []})


# ── Treasury ─────────────────────────────────────────────────────────────────

async def national_debt() -> dict:
    async def load() -> dict:
        data = await _json(
            "https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v2/accounting/od/debt_to_penny",
            {"sort": "-record_date", "page[size]": "260",
             "fields": "record_date,tot_pub_debt_out_amt,debt_held_public_amt"},
        )
        rows = [{"date": r["record_date"], "total": float(r["tot_pub_debt_out_amt"]),
                 "public": float(r["debt_held_public_amt"])} for r in data["data"]]
        rows.reverse()
        latest, prev = rows[-1], rows[0]
        days = max((datetime.fromisoformat(latest["date"]) - datetime.fromisoformat(prev["date"])).days, 1)
        return {
            "latest": latest,
            "per_second": (latest["total"] - prev["total"]) / (days * 86400),
            "series": rows,
        }

    return await cached("debt", 3600, load, None)


# ── BLS ──────────────────────────────────────────────────────────────────────

# What a family actually pays for, year over year (CPI-U, not seasonally adjusted).
KITCHEN = {
    "CUUR0000SAF11": "Groceries",
    "CUUR0000SETB01": "Gasoline",
    "CUUR0000SAH1": "Shelter",
    "CUUR0000SEHF01": "Electricity",
    "CUUR0000SAM": "Medical care",
    "CUUR0000SETA02": "Used cars",
}

async def labor() -> dict | None:
    async def load() -> dict:
        resp = await client().post(
            "https://api.bls.gov/publicAPI/v1/timeseries/data/",
            json={"seriesid": ["LNS14000000", "CUUR0000SA0", *KITCHEN]},
        )
        resp.raise_for_status()
        # BLS marks months it could not publish (e.g. a lapse in appropriations) with "-".
        series = {s["seriesID"]: [r for r in s["data"] if re.fullmatch(r"[\d.]+", r["value"])]
                  for s in resp.json()["Results"]["series"]}
        unemp = series["LNS14000000"]
        cpi = series["CUUR0000SA0"]
        cpi_now = float(cpi[0]["value"])
        cpi_year_ago = next(float(r["value"]) for r in cpi
                            if r["period"] == cpi[0]["period"] and int(r["year"]) == int(cpi[0]["year"]) - 1)
        def yoy(sid: str) -> float | None:
            rows = series.get(sid) or []
            if not rows:
                return None
            ago = next((float(r["value"]) for r in rows if r["period"] == rows[0]["period"]
                        and int(r["year"]) == int(rows[0]["year"]) - 1), None)
            return round((float(rows[0]["value"]) / ago - 1) * 100, 1) if ago else None

        return {
            "kitchen": [{"id": sid, "label": label, "yoy": yoy(sid)} for sid, label in KITCHEN.items()],
            "unemployment": {"value": float(unemp[0]["value"]), "prev": float(unemp[1]["value"]),
                             "period": f'{unemp[0]["periodName"]} {unemp[0]["year"]}',
                             "series": [float(r["value"]) for r in reversed(unemp[:12])]},
            "inflation": {"value": round((cpi_now / cpi_year_ago - 1) * 100, 1),
                          "period": f'{cpi[0]["periodName"]} {cpi[0]["year"]}'},
        }

    return await cached("bls", 6 * 3600, load, None)


# ── Federal Register ─────────────────────────────────────────────────────────

async def executive_orders() -> list[dict]:
    async def load() -> list[dict]:
        resp = await client().get(
            "https://www.federalregister.gov/api/v1/documents.json",
            params=[("conditions[presidential_document_type]", "executive_order"),
                    ("order", "newest"), ("per_page", "12"),
                    ("fields[]", "title"), ("fields[]", "signing_date"),
                    ("fields[]", "executive_order_number"), ("fields[]", "html_url"),
                    ("fields[]", "abstract")],
        )
        resp.raise_for_status()
        return [{"title": r["title"], "date": r.get("signing_date"),
                 "number": r.get("executive_order_number"), "url": r.get("html_url"),
                 "abstract": r.get("abstract")} for r in resp.json().get("results", [])]

    return await cached("eos", 3600, load, [])


# ── News ─────────────────────────────────────────────────────────────────────

DESKS: dict[str, tuple[str, str]] = {
    "white-house": ("White House", "White House OR President"),
    "congress": ("Congress", "Congress OR Senate OR \"House of Representatives\""),
    "economy": ("Economy", "economy OR inflation OR \"Federal Reserve\" OR tariffs"),
    "world": ("World", "\"foreign policy\" OR \"State Department\" OR diplomacy"),
    "defense": ("Defense", "Pentagon OR military OR \"national security\""),
    "courts": ("Courts", "\"Supreme Court\" OR \"federal judge\""),
    "energy": ("Energy", "energy OR oil OR climate OR grid"),
    "tech": ("Tech", "\"artificial intelligence\" OR cybersecurity OR semiconductors"),
    "health": ("Health", "\"public health\" OR CDC OR hospitals OR Medicare OR outbreak"),
}


def _clean(title: str) -> tuple[str, str | None]:
    m = re.match(r"^(.*)\s+-\s+([^-]+)$", title)
    return (m.group(1).strip(), m.group(2).strip()) if m else (title, None)


async def news(desk: str) -> list[dict]:
    label, query = DESKS.get(desk, DESKS["white-house"])

    async def load() -> list[dict]:
        resp = await client().get(
            "https://news.google.com/rss/search",
            params={"q": f"({query}) when:2d", "hl": "en-US", "gl": "US", "ceid": "US:en"},
            headers={"Accept": "application/rss+xml"},
        )
        resp.raise_for_status()
        root = ET.fromstring(resp.content)
        out = []
        for item in root.iter("item"):
            title, source = _clean(item.findtext("title") or "")
            src_el = item.find("source")
            when = item.findtext("pubDate")
            out.append({
                "title": title,
                "source": (src_el.text if src_el is not None else source) or "",
                "url": item.findtext("link"),
                "published": email.utils.parsedate_to_datetime(when).isoformat() if when else None,
                "desk": label,
            })
        out.sort(key=lambda n: n["published"] or "", reverse=True)
        seen, unique = set(), []
        for n in out:  # syndicated wires repeat the same headline across outlets
            key = re.sub(r"\W+", " ", n["title"].lower()).strip()[:80]
            if key not in seen:
                seen.add(key)
                unique.append(n)
        return unique[:30]

    return await cached(f"news:{desk}", 600, load, [])


async def all_news(per_desk: int = 6) -> dict[str, list[dict]]:
    results = await asyncio.gather(*(news(d) for d in DESKS))
    return {d: r[:per_desk] for d, r in zip(DESKS, results)}


# ── Hurricanes ───────────────────────────────────────────────────────────────

_STORM_CLASS = {"HU": "Hurricane", "TS": "Tropical Storm", "TD": "Tropical Depression",
                "STS": "Subtropical Storm", "STD": "Subtropical Depression",
                "PTC": "Potential Tropical Cyclone", "PC": "Post-tropical Cyclone"}


async def storms() -> dict:
    async def load() -> dict:
        data = await _json("https://www.nhc.noaa.gov/CurrentStorms.json")
        items = []
        for s in data.get("activeStorms", []):
            wind = int(s.get("intensity") or 0)
            items.append({
                "id": s.get("id"), "name": s.get("name"),
                "kind": _STORM_CLASS.get(s.get("classification"), s.get("classification")),
                "wind_kt": wind, "wind_mph": round(wind * 1.15078),
                "lat": s.get("latitudeNumeric"), "lon": s.get("longitudeNumeric"),
                "heading": s.get("movementDir"), "speed_mph": round((s.get("movementSpeed") or 0) * 1.15078),
                "basin": "Atlantic" if (s.get("id") or "").startswith("al") else "Pacific",
                "updated": s.get("lastUpdate"),
                "advisory": (s.get("publicAdvisory") or {}).get("url"),
            })
        return {"count": len(items), "items": items}

    return await cached("nhc", 900, load, {"count": 0, "items": []})


# ── Wildfires ────────────────────────────────────────────────────────────────

async def wildfires() -> dict:
    async def load() -> dict:
        data = await _json(
            "https://services3.arcgis.com/T4QMspbfLg3qTGWY/arcgis/rest/services/"
            "WFIGS_Incident_Locations_Current/FeatureServer/0/query",
            {"where": "IncidentSize >= 100", "outSR": "4326", "f": "json",
             "outFields": "IncidentName,IncidentSize,POOState,PercentContained,FireDiscoveryDateTime",
             "orderByFields": "IncidentSize DESC", "resultRecordCount": "300"},
        )
        items = []
        for f in data.get("features", []):
            a, g = f["attributes"], f.get("geometry") or {}
            if "x" not in g:
                continue
            items.append({
                "name": (a.get("IncidentName") or "").strip().title(),
                "acres": round(a.get("IncidentSize") or 0),
                "contained": a.get("PercentContained"),
                "state": (a.get("POOState") or "").replace("US-", ""),
                "lon": g["x"], "lat": g["y"],
                "discovered": datetime.fromtimestamp(a["FireDiscoveryDateTime"] / 1000, UTC).date().isoformat()
                if a.get("FireDiscoveryDateTime") else None,
            })
        return {"count": len(items), "acres": sum(i["acres"] for i in items),
                "uncontained": sum(1 for i in items if (i["contained"] or 0) < 50), "items": items}

    return await cached("fires", 1800, load, {"count": 0, "acres": 0, "uncontained": 0, "items": []})


# ── Cyber: CISA Known Exploited Vulnerabilities ─────────────────────────────

async def cyber() -> dict:
    async def load() -> dict:
        data = await _json("https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json")
        vulns = sorted(data.get("vulnerabilities", []), key=lambda v: v.get("dateAdded", ""), reverse=True)
        since = (datetime.now(UTC) - timedelta(days=30)).date().isoformat()
        recent = [v for v in vulns if v.get("dateAdded", "") >= since]
        return {
            "total": len(vulns),
            "last_30d": len(recent),
            "ransomware_30d": sum(1 for v in recent if v.get("knownRansomwareCampaignUse") == "Known"),
            "items": [{"cve": v["cveID"], "vendor": v.get("vendorProject"), "product": v.get("product"),
                       "name": v.get("vulnerabilityName"), "added": v.get("dateAdded"),
                       "due": v.get("dueDate"),
                       "ransomware": v.get("knownRansomwareCampaignUse") == "Known"} for v in vulns[:12]],
        }

    return await cached("kev", 3600, load, {"total": 0, "last_30d": 0, "ransomware_30d": 0, "items": []})


# ── Space weather (grid risk) ────────────────────────────────────────────────

async def space_weather() -> dict | None:
    async def load() -> dict:
        rows = await _json("https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json")
        if rows and isinstance(rows[0], list):  # older array-of-arrays shape
            rows = [{"time_tag": r[0], "Kp": float(r[1])} for r in rows[1:]]
        series = [{"t": r["time_tag"], "kp": float(r["Kp"])} for r in rows][-24:]
        latest = series[-1]["kp"]
        scale = "G4" if latest >= 8 else "G3" if latest >= 7 else "G2" if latest >= 6 else "G1" if latest >= 5 else None
        return {"kp": latest, "max_72h": max(s["kp"] for s in series), "storm": scale,
                "series": [s["kp"] for s in series]}

    return await cached("swpc", 900, load, None)


# ── Treasury yield curve ─────────────────────────────────────────────────────

async def yields() -> dict | None:
    async def load() -> dict:
        year = datetime.now(UTC).year
        resp = await client().get(
            f"https://home.treasury.gov/resource-center/data-chart-center/interest-rates/"
            f"daily-treasury-rates.csv/{year}/all",
            params={"type": "daily_treasury_yield_curve", "field_tdr_date_value": str(year),
                    "_format": "csv"},
            headers={"Accept": "text/csv"},
        )
        resp.raise_for_status()
        lines = [l.split(",") for l in resp.text.strip().splitlines()]
        head = [h.strip('"') for h in lines[0]]
        rows = [dict(zip(head, r)) for r in lines[1:]]  # newest first
        pick = lambda r, k: float(r[k]) if r.get(k) not in (None, "", "N/A") else None
        latest = rows[0]
        curve = [{"tenor": t, "rate": pick(latest, t)} for t in
                 ("1 Mo", "3 Mo", "6 Mo", "1 Yr", "2 Yr", "5 Yr", "10 Yr", "30 Yr") if pick(latest, t) is not None]
        ten = [pick(r, "10 Yr") for r in reversed(rows[:90])]
        two, tenv = pick(latest, "2 Yr"), pick(latest, "10 Yr")
        return {"date": latest["Date"], "ten_year": tenv, "two_year": two,
                "spread": round(tenv - two, 2) if tenv and two else None,
                "ten_series": [v for v in ten if v is not None], "curve": curve}

    return await cached("yields", 3600, load, None)


# ── Congress ─────────────────────────────────────────────────────────────────

async def congress() -> list[dict]:
    async def load() -> list[dict]:
        data = await _json("https://api.congress.gov/v3/bill",
                           {"api_key": os.environ.get("CONGRESS_API_KEY", "DEMO_KEY"), "limit": "15",
                            "sort": "updateDate desc", "format": "json"})
        out = []
        for b in data.get("bills", []):
            kind = b.get("type", "")
            out.append({
                "id": f"{kind}.{b.get('number')}",
                "label": f"{'S.' if kind == 'S' else 'H.R.' if kind == 'HR' else kind} {b.get('number')}",
                "title": b.get("title"),
                "chamber": b.get("originChamber"),
                "action": (b.get("latestAction") or {}).get("text"),
                "action_date": (b.get("latestAction") or {}).get("actionDate"),
                "url": f"https://www.congress.gov/bill/{b.get('congress')}th-congress/"
                       f"{'senate' if kind.startswith('S') else 'house'}-bill/{b.get('number')}",
            })
        return out

    return await cached("congress", 3600, load, [])


# ── Deficit: Monthly Treasury Statement ──────────────────────────────────────

_FY_MONTHS = ["October", "November", "December", "January", "February", "March", "April", "May",
              "June", "July", "August", "September"]


async def deficit() -> dict | None:
    async def load() -> dict:
        data = await _json(
            "https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v1/accounting/mts/mts_table_1",
            {"sort": "-record_date", "page[size]": "20",
             "fields": "record_date,classification_desc,current_month_gross_rcpt_amt,"
                       "current_month_gross_outly_amt,current_month_dfct_sur_amt"},
        )
        rows = data["data"]
        latest = rows[0]["record_date"]
        rows = [r for r in rows if r["record_date"] == latest]
        num = lambda v: float(v) if v not in (None, "null", "") else None
        by = {r["classification_desc"]: r for r in rows}
        ytd = by.get("Year-to-Date", {})
        fy = next((r["classification_desc"] for r in rows if r["classification_desc"].startswith("FY ")), "")
        months = [{"month": m[:3], "deficit": num(by[m]["current_month_dfct_sur_amt"])}
                  for m in _FY_MONTHS if m in by]
        return {
            "as_of": latest, "fiscal_year": fy,
            "receipts": num(ytd.get("current_month_gross_rcpt_amt")),
            "outlays": num(ytd.get("current_month_gross_outly_amt")),
            "deficit": num(ytd.get("current_month_dfct_sur_amt")),
            "months": months,
        }

    return await cached("mts", 6 * 3600, load, None)
