"""Turns the live feeds into compact text an advisor can reason over.

Every advisor gets the date and the top headlines; each then gets the feeds and
news desks its portfolio reads (see Advisor.feeds / Advisor.desks).
"""

from __future__ import annotations

import asyncio

from ..data import markets, sources
from .roster import Advisor


def _money(x: float) -> str:
    return f"${x / 1e12:,.2f} trillion"


async def snapshot() -> dict:
    keys = ("nws", "fema", "quakes", "debt", "labor", "eos", "storms", "fires", "cyber", "swpc",
            "yields", "congress", "deficit", "news", "markets", "office_markets")
    values = await asyncio.gather(
        sources.weather_alerts(), sources.fema_declarations(), sources.earthquakes(),
        sources.national_debt(), sources.labor(), sources.executive_orders(), sources.storms(),
        sources.wildfires(), sources.cyber(), sources.space_weather(), sources.yields(),
        sources.congress(), sources.deficit(), sources.all_news(5), markets.board(),
        markets.all_offices(),
    )
    return dict(zip(keys, values))


def _feed_text(name: str, s: dict) -> str | None:
    if name == "nws" and s["nws"]["total"]:
        n = s["nws"]
        top_states = sorted(n["by_state"].items(), key=lambda kv: -kv[1])[:6]
        severe = [a for a in n["alerts"] if a["rank"] >= 3][:6]
        lines = [f"NWS: {n['total']} active weather alerts ({n['severe']} severe or extreme). "
                 f"Most alerts: {', '.join(f'{k} {v}' for k, v in top_states)}."]
        lines += [f"  - {a['event']} ({a['severity']}) — {', '.join(a['states'])}: {a['area'][:120]}"
                  for a in severe]
        return "\n".join(lines)
    if name == "fema" and s["fema"]["items"]:
        f = s["fema"]
        rows = [f"  - {d['date']} {d['state']} {d['incident']}: {d['title']} ({d['type']}, {d['areas']} areas)"
                for d in f["items"][:8]]
        return f"FEMA: {f['last_30d']} declarations in the last 30 days. Latest:\n" + "\n".join(rows)
    if name == "quakes" and s["quakes"]["items"]:
        q = s["quakes"]
        rows = [f"  - M{e['mag']:.1f} {e['place']}" for e in q["items"][:5]]
        return f"USGS: {q['count']} U.S. earthquakes M2.5+ in the past day.\n" + "\n".join(rows)
    if name == "debt" and s["debt"]:
        d = s["debt"]
        return (f"Treasury: total public debt {_money(d['latest']['total'])} as of {d['latest']['date']} "
                f"(held by the public {_money(d['latest']['public'])}); growing about "
                f"${d['per_second'] * 86400 / 1e9:,.1f} billion per day over the past year.")
    if name == "labor" and s["labor"]:
        lab = s["labor"]
        return (f"BLS: unemployment {lab['unemployment']['value']}% ({lab['unemployment']['period']}, "
                f"prior month {lab['unemployment']['prev']}%); CPI inflation "
                f"{lab['inflation']['value']}% year over year ({lab['inflation']['period']}). Kitchen table, "
                f"year over year: " + ", ".join(f"{k['label'].lower()} {k['yoy']:+}%" for k in lab.get("kitchen", [])
                                                 if k["yoy"] is not None) + ".")
    if name == "deficit" and s["deficit"]:
        d = s["deficit"]
        return (f"Monthly Treasury Statement ({d['fiscal_year']}, through {d['as_of']}): receipts "
                f"{_money(d['receipts'])}, outlays {_money(d['outlays'])}, deficit {_money(d['deficit'])}.")
    if name == "storms" and s["storms"]["items"]:
        rows = [f"  - {x['kind']} {x['name']} ({x['basin']}): {x['wind_mph']} mph winds at "
                f"{x['lat']}, {x['lon']}, moving {x['speed_mph']} mph" for x in s["storms"]["items"]]
        return "NHC — active tropical cyclones:\n" + "\n".join(rows)
    if name == "fires" and s["fires"]["items"]:
        f = s["fires"]
        rows = [f"  - {x['name']} ({x['state']}): {x['acres']:,} acres, {x['contained'] or 0:.0f}% contained"
                for x in f["items"][:6]]
        return (f"NIFC: {f['count']} active wildfires over 100 acres, {f['acres']:,} acres total, "
                f"{f['uncontained']} under half contained.\n" + "\n".join(rows))
    if name == "cyber" and s["cyber"]["items"]:
        c = s["cyber"]
        rows = [f"  - {v['cve']} {v['vendor']} {v['product']}: {v['name']}"
                f"{' (used in ransomware)' if v['ransomware'] else ''} — added {v['added']}"
                for v in c["items"][:6]]
        return (f"CISA KEV: {c['last_30d']} newly exploited vulnerabilities in 30 days "
                f"({c['ransomware_30d']} tied to ransomware).\n" + "\n".join(rows))
    if name == "swpc" and s["swpc"]:
        w = s["swpc"]
        return (f"NOAA space weather: planetary Kp {w['kp']} now, max {w['max_72h']} over 72h"
                f"{'; geomagnetic storm ' + w['storm'] if w['storm'] else '; no geomagnetic storm'}.")
    if name == "yields" and s["yields"]:
        y = s["yields"]
        return (f"Treasury yields ({y['date']}): 10-year {y['ten_year']}%, 2-year {y['two_year']}%, "
                f"2s10s spread {y['spread']} points.")
    if name == "congress" and s["congress"]:
        rows = [f"  - {b['label']} {b['title']} — {b['action'][:110] if b['action'] else ''}"
                for b in s["congress"][:6]]
        return "Congress — most recently active bills:\n" + "\n".join(rows)
    if name.startswith("markets"):
        wanted = {"markets:war": ("war",), "markets:economy": ("economy",),
                  "markets:politics": ("administration", "elections")}.get(name, ())
        return markets.brief_text(s.get("markets"), wanted)
    if name == "eos" and s["eos"]:
        rows = [f"  - EO {e['number'] or ''} ({e['date']}): {e['title']}" for e in s["eos"][:6]]
        return "Federal Register — latest executive orders:\n" + "\n".join(rows)
    return None


def _desk_text(desk: str, s: dict) -> str | None:
    items = s["news"].get(desk) or []
    if not items:
        return None
    label = sources.DESKS[desk][0]
    return f"Headlines — {label}:\n" + "\n".join(f"  - {n['title']} ({n['source']})" for n in items[:5])


def for_advisor(a: Advisor, s: dict) -> str:
    blocks = [_feed_text(f, s) for f in a.feeds] + [_desk_text(d, s) for d in a.desks]
    if "white-house" not in a.desks:
        blocks.append(_desk_text("white-house", s))
    blocks.append(markets.office_text((s.get("office_markets") or {}).get(a.id)))
    return "\n\n".join(b for b in blocks if b) or "No live data for this portfolio right now."


def full(s: dict) -> str:
    blocks = [_feed_text(f, s) for f in ("nws", "storms", "fires", "fema", "quakes", "debt", "deficit", "yields",
                                          "labor", "cyber", "swpc", "eos", "congress", "markets")]
    blocks += [_desk_text(d, s) for d in sources.DESKS]
    return "\n\n".join(b for b in blocks if b)
