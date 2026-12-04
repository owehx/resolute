"""Prediction markets: what people with money on the line expect to happen.

  Polymarket Gamma   gamma-api.polymarket.com    events, markets, prices (public, keyless)
  Polymarket CLOB    clob.polymarket.com         price history per outcome token

Two products:
  board()      a short, curated board of the markets a President should watch —
               war and peace, the economy and the Fed, the administration, the next elections
  midterms()   the 2026 midterms, scored: what the markets said on election morning
               against what voters did, race by race, with the control markets' full history
"""

from __future__ import annotations

import asyncio
import json
import re
import time
from typing import Any

from .cache import cached
from .sources import _json

GAMMA = "https://gamma-api.polymarket.com"
CLOB = "https://clob.polymarket.com"

# 06:00 ET on election day, Tuesday November 3, 2026 — "what the markets said that morning".
ELECTION_MORNING = 1793703600
ELECTION_DAY = "2026-11-03"

SECTIONS = [
    {"id": "war", "title": "War and peace", "tags": ["geopolitics", "ukraine", "china", "iran"], "n": 4},
    {"id": "economy", "title": "The economy and the Fed", "tags": ["fed", "economy", "inflation"], "n": 3},
    {"id": "administration", "title": "The administration", "tags": ["trump-cabinet"], "n": 3},
    {"id": "elections", "title": "The next elections", "tags": ["world-elections"], "n": 4},
]

# Markets that are entertainment, not intelligence.
_NOISE = re.compile(r"tweets?|insult|say .+ during|mention|largest company|# of|announcer|"
                    r"gas prices on|what will gas hit", re.IGNORECASE)
_PLACEHOLDER = re.compile(r"^(person|option|party|candidate|other|outcome)\s*[a-z]?$|^[a-z]$", re.IGNORECASE)
_ELECTION = re.compile(r"election|prime minister|president of|nominee", re.IGNORECASE)
_TOPICS = {
    "iran": re.compile(r"iran|hormuz", re.IGNORECASE),
    "russia": re.compile(r"russia|ukrain|putin|nato", re.IGNORECASE),
    "china": re.compile(r"china|taiwan|xi\b|beijing", re.IGNORECASE),
    "israel": re.compile(r"israel|gaza|hamas|hezbollah", re.IGNORECASE),
}
_LADDER = re.compile(r"(by|through|before)\s*(\.\.\.|…|___|\?)|by\.\.\.|by…", re.IGNORECASE)


def _f(x: Any) -> float:
    try:
        return float(x)
    except (TypeError, ValueError):
        return 0.0


def _prices(m: dict) -> list[float]:
    try:
        return [float(p) for p in json.loads(m.get("outcomePrices") or "[]")]
    except (ValueError, TypeError):
        return []


def _token(m: dict) -> str | None:
    try:
        ids = json.loads(m.get("clobTokenIds") or "[]")
        return ids[0] if ids else None
    except (ValueError, TypeError):
        return None


def _label(m: dict) -> str:
    return (m.get("groupItemTitle") or m.get("question") or "").strip()


def _party(name: str) -> str | None:
    m = re.search(r"\((D|R|I)\)", name)
    if m:
        return m.group(1)
    if re.search(r"democrat", name, re.IGNORECASE):
        return "D"
    if re.search(r"republican", name, re.IGNORECASE):
        return "R"
    return None


_MONTHS = {m: i for i, m in enumerate(
    ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october",
     "november", "december"], 1)}


def _label_date(label: str, end: str) -> str | None:
    """'November 4' / 'March 31, 2027' → 'YYYY-MM-DD' (year from the label, else the market's end)."""
    m = re.match(r"([A-Za-z]+)\s+(\d{1,2})(?:,\s*(\d{4}))?", label.strip())
    if not m or m.group(1).lower() not in _MONTHS:
        return None
    year = m.group(3) or (end[:4] if end else time.strftime("%Y"))
    return f"{year}-{_MONTHS[m.group(1).lower()]:02d}-{int(m.group(2)):02d}"


def _shape(e: dict) -> dict | None:
    """One event, as the board shows it: the outcomes that matter, priced."""
    markets = [m for m in e.get("markets") or [] if not m.get("closed") and _prices(m)]
    markets = [m for m in markets if not _PLACEHOLDER.match(_label(m))]
    if not markets:
        return None
    single = len(e.get("markets") or []) == 1
    ladder = bool(_LADDER.search(e.get("title") or "")) and not single
    outs = []
    for m in markets:
        p = _prices(m)[0]
        outs.append({
            "label": "Yes" if single else _label(m), "p": round(p, 4),
            "d1": round(_f(m.get("oneDayPriceChange")), 4), "d7": round(_f(m.get("oneWeekPriceChange")), 4),
            "token": _token(m), "end": (m.get("endDate") or "")[:10], "volume": round(_f(m.get("volume"))),
        })
    if ladder:
        # Dates already behind us are settled in all but name; show what is still ahead.
        today = time.strftime("%Y-%m-%d", time.localtime())
        for o in outs:
            o["date"] = _label_date(o["label"], o["end"])
        outs.sort(key=lambda o: o["date"] or o["end"])
        outs = [o for o in outs if o["p"] > 0.004 and (o["date"] or o["end"] or today) >= today][:6]
        for o in outs:
            o.pop("date", None)
    else:
        outs.sort(key=lambda o: -o["p"])
        outs = [o for o in outs if o["p"] > 0.004][:5]
    if not outs:
        return None
    return {
        "id": e.get("id"), "title": e.get("title"), "slug": e.get("slug"),
        "url": f"https://polymarket.com/event/{e.get('slug')}", "image": e.get("image") or e.get("icon"),
        "volume": round(_f(e.get("volume"))), "volume24h": round(_f(e.get("volume24hr"))),
        "end": (e.get("endDate") or "")[:10], "kind": "binary" if single else ("ladder" if ladder else "multi"),
        "outcomes": outs,
    }


async def _events(tag: str, closed: bool, limit: int, order: str = "volume24hr") -> list[dict]:
    params = {"tag_slug": tag, "closed": str(closed).lower(), "order": order, "ascending": "false",
              "limit": str(limit)}
    if not closed:
        params["active"] = "true"
    return await _json(f"{GAMMA}/events", params)


async def board() -> dict:
    async def load() -> dict:
        tags = sorted({t for s in SECTIONS for t in s["tags"]})
        results = await asyncio.gather(*(_events(t, False, 12) for t in tags), return_exceptions=True)
        by_tag = {t: (r if isinstance(r, list) else []) for t, r in zip(tags, results)}
        used: set[str] = set()
        topics_used: set[str] = set()
        seen_titles: list[set[str]] = []
        sections = []
        for s in SECTIONS:
            pool = sorted({e["id"]: e for t in s["tags"] for e in by_tag[t]}.values(),
                          key=lambda e: -_f(e.get("volume24hr")))
            cards = []
            for e in pool:
                if e["id"] in used or _NOISE.search(e.get("title") or ""):
                    continue
                if s["id"] != "administration" and re.search(r"\bout as\b|out by|leave the .*cabinet", e["title"], re.IGNORECASE):
                    continue  # personnel markets live under the administration
                if s["id"] == "war" and _ELECTION.search(e["title"]):
                    continue  # elections abroad live under elections
                if re.search(r"Presidential (Nominee|Election Winner) 2028", e["title"]):
                    continue  # the 2028 field has its own chart
                words = set(re.findall(r"[a-z]+", e["title"].lower()))
                if any(len(words & w) / max(1, len(words | w)) > 0.6 for w in seen_titles):
                    continue  # near-duplicate of a market already on the board
                topic = next((k for k, rx in _TOPICS.items() if rx.search(e["title"])), None)
                if s["id"] == "war" and topic and topic in topics_used:
                    continue  # one market per conflict keeps the board readable
                shaped = _shape(e)
                if shaped and _f(e.get("volume")) > 25_000:
                    cards.append(shaped)
                    used.add(e["id"])
                    seen_titles.append(words)
                    if topic:
                        topics_used.add(topic)
                if len(cards) >= s["n"]:
                    break
            sections.append({"id": s["id"], "title": s["title"], "events": cards})
        return {"sections": sections, "updated": time.time()}

    return await cached("pm:board", 300, load, {"sections": [], "updated": None})


async def history(token: str, interval: str = "1m") -> list[list[float]]:
    fidelity = {"1d": 10, "1w": 60, "1m": 180, "3m": 720, "max": 1440}.get(interval, 180)
    api_interval = "max" if interval == "3m" else interval

    async def load() -> list[list[float]]:
        data = await _json(f"{CLOB}/prices-history",
                           {"market": token, "interval": api_interval, "fidelity": str(fidelity)})
        rows = [[int(x["t"]), round(float(x["p"]), 4)] for x in data.get("history", [])]
        if interval == "3m":
            rows = [r for r in rows if r[0] >= time.time() - 92 * 86400]
        return rows

    return await cached(f"pm:h:{token}:{interval}", 900, load, [])


# ── The midterms, scored ─────────────────────────────────────────────────────

_RACE = re.compile(r"^(?P<where>.+?)\s+(?P<office>Senate|Governor|House)\s+Election Winner", re.IGNORECASE)
_CONTROL = {
    "house": "Which party will win the House in 2026?",
    "senate": "Which party will win the Senate in 2026?",
}


def _winner(e: dict) -> tuple[dict | None, bool]:
    """The market that resolved YES (called), else the >90% favourite (projected)."""
    ms = [m for m in e.get("markets") or [] if _prices(m) and not _PLACEHOLDER.match(_label(m))]
    for m in ms:
        if m.get("closed") and _prices(m)[0] >= 0.99:
            return m, True
    live = sorted((m for m in ms if not m.get("closed")), key=lambda m: -_prices(m)[0])
    if live and _prices(live[0])[0] >= 0.9:
        return live[0], False
    return None, False


async def _morning(token: str) -> tuple[float | None, float | None, list[list[float]]]:
    """(price on election morning, price a month earlier, the last month hourly-ish)."""
    h = await history(token, "1m")
    pre = [r for r in h if r[0] <= ELECTION_MORNING]
    if not pre:
        return None, None, h
    return pre[-1][1], pre[0][1], h


async def midterms() -> dict:
    async def load() -> dict:
        closed, open_ = await asyncio.gather(_events("midterms", True, 100, "volume"),
                                             _events("midterms", False, 100, "volume"))
        events = {e["id"]: e for e in [*closed, *open_]}.values()
        races, control = [], {}
        for e in events:
            title = (e.get("title") or "").strip()
            for key, t in _CONTROL.items():
                if title == t:
                    control[key] = e
            if title.startswith("Balance of Power: 2026"):
                control["balance"] = e
            m = _RACE.match(title)
            if not m or _f(e.get("volume")) < 40_000:
                continue
            win, called = _winner(e)
            if not win:
                continue
            others = [x for x in e.get("markets") or [] if x is not win and _prices(x)
                      and not _PLACEHOLDER.match(_label(x))]
            runner = max(others, key=lambda x: _f(x.get("volume")), default=None)
            races.append({"event": e, "win": win, "runner": runner, "called": called,
                          "where": m.group("where").strip(), "office": m.group("office").title()})

        gate = asyncio.Semaphore(8)

        async def score(r: dict) -> dict | None:
            tok = _token(r["win"])
            if not tok:
                return None
            async with gate:
                morning, month, series = await _morning(tok)
            if morning is None:
                return None
            name = _label(r["win"])
            runner = _label(r["runner"]) if r["runner"] else None
            return {
                "where": r["where"], "office": r["office"], "winner": name, "party": _party(name),
                "runner_up": runner, "runner_party": _party(runner or ""),
                "morning": morning, "month_before": month, "called": r["called"],
                "volume": round(_f(r["event"].get("volume"))), "url": f"https://polymarket.com/event/{r['event'].get('slug')}",
                "series": [p for i, p in enumerate(series) if i % 2 == 0 or i == len(series) - 1],
            }

        scored = [x for x in await asyncio.gather(*(score(r) for r in races)) if x]
        scored.sort(key=lambda x: (["Senate", "Governor", "House"].index(x["office"]), -x["volume"]))

        async def control_series(e: dict | None) -> dict | None:
            if not e:
                return None
            win, called = _winner(e)
            if not win or not _token(win):
                return None
            async with gate:
                daily = await history(_token(win), "max")
            series = [r for r in daily if r[0] >= ELECTION_MORNING - 200 * 86400]
            pre = [r for r in series if r[0] <= ELECTION_MORNING]
            alts = sorted((m for m in e.get("markets") or [] if m is not win and _prices(m)
                           and not _PLACEHOLDER.match(_label(m))), key=lambda m: -_f(m.get("volume")))[:3]
            return {"title": e.get("title"), "winner": _label(win), "party": _party(_label(win)), "called": called,
                    "morning": pre[-1][1] if pre else None, "series": series, "volume": round(_f(e.get("volume"))),
                    "alternatives": [_label(m) for m in alts], "url": f"https://polymarket.com/event/{e.get('slug')}"}

        house, senate, balance = await asyncio.gather(
            control_series(control.get("house")), control_series(control.get("senate")),
            control_series(control.get("balance")))

        judged = [r for r in scored if r["morning"] is not None]
        right = [r for r in judged if r["morning"] > 0.5]
        brier = sum((1 - r["morning"]) ** 2 for r in judged) / len(judged) if judged else None
        upsets = sorted((r for r in judged if r["morning"] <= 0.5), key=lambda r: r["morning"])
        buckets = []
        for lo, hi in ((0.5, 0.7), (0.7, 0.9), (0.9, 1.01)):
            # Each race seen from its favourite's side: did the favourite win?
            fav = [r for r in judged if lo <= max(r["morning"], 1 - r["morning"]) < hi]
            hits = [r for r in fav if r["morning"] > 0.5]
            buckets.append({"band": f"{int(lo * 100)}–{min(int(hi * 100), 100)}%", "races": len(fav),
                            "favourite_won": len(hits)})
        return {
            "election_day": ELECTION_DAY, "morning_ts": ELECTION_MORNING,
            "house": house, "senate": senate, "balance": balance,
            "races": scored,
            "score": {"races": len(judged), "called_right": len(right),
                      "brier": round(brier, 3) if brier is not None else None,
                      "upsets": [{k: u[k] for k in ("where", "office", "winner", "morning")} for u in upsets[:5]],
                      "calibration": buckets},
        }

    return await cached("pm:midterms", 3 * 3600, load, None)


# ── For the council's briefings ──────────────────────────────────────────────

def brief_text(b: dict | None, sections: tuple[str, ...] = ()) -> str | None:
    if not b or not b.get("sections"):
        return None
    lines = ["Polymarket — what traders with money on it expect (probabilities, change over 7 days):"]
    for s in b["sections"]:
        if sections and s["id"] not in sections:
            continue
        for e in s["events"]:
            outs = e["outcomes"][:3]
            odds = "; ".join(f"{o['label']} {o['p'] * 100:.0f}%"
                             + (f" ({o['d7'] * 100:+.0f} pts)" if abs(o["d7"]) >= 0.02 else "") for o in outs)
            lines.append(f"  - {e['title']}: {odds}")
    return "\n".join(lines) if len(lines) > 1 else None


# ── Each office's own markets ────────────────────────────────────────────────

_OFFICE: dict[str, tuple[tuple[str, ...], str]] = {
    "nsa": (("geopolitics", "iran", "ukraine", "china"), r"ceasefire|invade|clash|strike|nuclear|blockade|war|nato|hormuz"),
    "state": (("geopolitics", "ukraine", "world-elections"), r"ceasefire|peace|agreement|deal|talks|prime minister|meet"),
    "defense": (("geopolitics", "china", "trump-cabinet"), r"invade|military|clash|strike|hegseth|nato|blockade|troops"),
    "treasury": (("fed", "economy", "commodities"), r"fed|rate|gold|recession|hormuz|tariff|treasury|bitcoin"),
    "nec": (("fed", "inflation", "economy"), r"inflation|cpi|pce|gas|fed|unemployment|jobs|recession"),
    "dhs": (("hurricanes", "climate", "government-shutdown"), r"hurricane|landfall|cyclone|el ni|earthquake|shutdown"),
    "dni": (("geopolitics", "iran", "china", "ukraine"), r"nuclear|invade|deal|putin|clash|regime|out as|leader"),
    "counsel": (("scotus", "courts", "trump-cabinet"), r"supreme court|retire|vacancy|confirmed|out as|out by|impeach|pardon"),
    "energy": (("oil", "commodities"), r"crude|wti|oil|hormuz|diesel|blockade|gas"),
    "hhs": (("health", "science"), r"fda|plague|vaccine|lab leak|outbreak|commissioner|measles|bird flu|h5n1"),
    "ostp": (("ai", "tech", "space"), r"\bai\b|model|starship|anthropic|openai|gpt|bubble|spacex|quantum|chip"),
    "omb": (("government-shutdown", "economy", "fed"), r"shutdown|deficit|debt|recession|tariff|fed"),
    "comms": (("approval", "world-elections", "trump-cabinet"), r"approval|nominee|election winner|out as"),
}
_OFFICE_NOISE = re.compile(r"highest temperature|tweets?|aliens|insult|# of|say .+ during", re.IGNORECASE)


async def _tag(tag: str) -> list[dict]:
    return await cached(f"pm:tag:{tag}", 300, lambda: _events(tag, False, 15), [])


async def for_office(aid: str, n: int = 4) -> list[dict]:
    tags, include = _OFFICE.get(aid, ((), ""))
    if not tags:
        return []
    pools = await asyncio.gather(*(_tag(t) for t in tags))
    seen, out, words_seen = set(), [], []
    rx = re.compile(include, re.IGNORECASE)
    for e in sorted((e for p in pools for e in p), key=lambda e: -_f(e.get("volume24hr"))):
        title = e.get("title") or ""
        if e["id"] in seen or _OFFICE_NOISE.search(title) or not rx.search(title):
            continue
        seen.add(e["id"])
        words = set(re.findall(r"[a-z]+", title.lower()))
        if any(len(words & w) / max(1, len(words | w)) > 0.6 for w in words_seen):
            continue
        shaped = _shape(e)
        if shaped and _f(e.get("volume")) > 10_000:
            out.append(shaped)
            words_seen.append(words)
        if len(out) >= n:
            break
    return out


async def all_offices() -> dict[str, list[dict]]:
    ids = list(_OFFICE)
    rows = await asyncio.gather(*(for_office(a) for a in ids), return_exceptions=True)
    return {a: (r if isinstance(r, list) else []) for a, r in zip(ids, rows)}


def office_text(events: list[dict] | None) -> str | None:
    if not events:
        return None
    lines = ["Prediction markets on your portfolio (Polymarket; probability, 7-day change):"]
    for e in events:
        odds = "; ".join(f"{o['label']} {o['p'] * 100:.0f}%" + (f" ({o['d7'] * 100:+.0f})" if abs(o["d7"]) >= 0.02 else "")
                         for o in e["outcomes"][:3])
        lines.append(f"  - {e['title']}: {odds}")
    return "\n".join(lines)


# ── The 2028 field ───────────────────────────────────────────────────────────

def _norm(name: str) -> str:
    return re.sub(r"[^a-z]", "", name.lower())


async def field_2028() -> dict:
    async def load() -> dict:
        pool = await _events("world-elections", False, 20)
        pick = {k: next((e for e in pool if e.get("title", "").startswith(t)), None) for k, t in (
            ("D", "Democratic Presidential Nominee 2028"), ("R", "Republican Presidential Nominee 2028"),
            ("win", "Presidential Election Winner 2028"))}
        win, by_surname = {}, {}
        for m in (pick["win"] or {}).get("markets") or []:
            if not m.get("closed") and _prices(m):
                v = (_prices(m)[0], _f(m.get("oneWeekPriceChange")))
                win[_norm(_label(m))] = v
                words = re.findall(r"[a-z]+", _label(m).lower().replace("jr", ""))
                if words:
                    by_surname.setdefault(words[-1], v)
        out = {}
        for party in ("D", "R"):
            e = pick[party]
            rows = []
            for m in (e or {}).get("markets") or []:
                if m.get("closed") or not _prices(m) or _PLACEHOLDER.match(_label(m)):
                    continue
                p = _prices(m)[0]
                if p < 0.02:
                    continue
                surname = (re.findall(r"[a-z]+", _label(m).lower().replace("jr", "")) or [""])[-1]
                w = win.get(_norm(_label(m))) or by_surname.get(surname)
                rows.append({"name": _label(m), "nomination": round(p, 4), "d7": round(_f(m.get("oneWeekPriceChange")), 4),
                             "presidency": round(w[0], 4) if w else None, "token": _token(m)})
            rows.sort(key=lambda r: -r["nomination"])
            out[party] = {"title": e.get("title") if e else None, "volume": round(_f((e or {}).get("volume"))),
                          "url": f"https://polymarket.com/event/{e.get('slug')}" if e else None, "candidates": rows[:7]}
        return {**out, "winner_volume": round(_f((pick["win"] or {}).get("volume")))}

    return await cached("pm:2028", 600, load, {"D": None, "R": None})


# ── Search ───────────────────────────────────────────────────────────────────

async def search(q: str, n: int = 6) -> list[dict]:
    q = q.strip()[:80]
    if not q:
        return []

    async def load() -> list[dict]:
        data = await _json(f"{GAMMA}/public-search", {"q": q, "limit_per_type": "12", "events_status": "active"})
        out = []
        for e in data.get("events") or []:
            if e.get("closed") or _NOISE.search(e.get("title") or ""):
                continue
            shaped = _shape(e)
            if shaped:
                out.append(shaped)
        out.sort(key=lambda e: -e["volume"])
        return out[:n]

    return await cached(f"pm:search:{q.lower()}", 300, load, [])


# ── Public opinion, as priced live on two exchanges ──────────────────────────

KALSHI = "https://api.elections.kalshi.com/trade-api/v2"


def _bracket(label: str) -> tuple[float | None, float | None]:
    """'38.5–38.9' → (38.5, 38.9); '<37.5' → (None, 37.5); '39.5+' → (39.5, None)."""
    nums = [float(x) for x in re.findall(r"\d+(?:\.\d+)?", label)]
    if not nums:
        return None, None
    if label.strip().startswith(("<", "Below", "below")):
        return None, nums[0]
    if label.strip().endswith("+") or label.lower().startswith("above"):
        return nums[0], None
    return (nums[0], nums[1]) if len(nums) > 1 else (nums[0], nums[0])


def _expected(rows: list[dict]) -> float | None:
    """Probability-weighted midpoint of a bracket ladder (open ends get a half-step)."""
    total = sum(r["p"] for r in rows)
    if total <= 0:
        return None
    acc = 0.0
    for r in rows:
        lo, hi = r["lo"], r["hi"]
        mid = (lo + hi) / 2 if lo is not None and hi is not None else (hi - 0.3 if hi is not None else (lo or 0) + 0.3)
        acc += mid * r["p"]
    return round(acc / total, 2)


async def _poly_approval() -> dict | None:
    events = await _tag("approval")
    daily = [e for e in events if re.match(r"Trump approval rating on ", e.get("title") or "")]
    if not daily:
        return None
    e = min(daily, key=lambda e: e.get("endDate") or "")
    rows = []
    for m in e.get("markets") or []:
        if m.get("closed") or not _prices(m):
            continue
        lo, hi = _bracket(_label(m))
        rows.append({"label": _label(m), "lo": lo, "hi": hi, "p": _prices(m)[0], "token": _token(m)})
    rows.sort(key=lambda r: (r["lo"] if r["lo"] is not None else -1))
    return {"source": "Polymarket", "title": e.get("title"), "date": (e.get("endDate") or "")[:10],
            "url": f"https://polymarket.com/event/{e.get('slug')}", "volume": round(_f(e.get("volume"))),
            "expected": _expected(rows), "brackets": rows}


async def _kalshi_approval() -> dict | None:
    data = await _json(f"{KALSHI}/events", {"status": "open", "limit": "3", "with_nested_markets": "true",
                                            "series_ticker": "KXAPRPOTUS"})
    events = sorted(data.get("events") or [], key=lambda e: e.get("event_ticker") or "")
    if not events:
        return None
    e = events[0]
    rows = []
    for m in e.get("markets") or []:
        bid, ask, last = _f(m.get("yes_bid_dollars")), _f(m.get("yes_ask_dollars")), _f(m.get("last_price_dollars"))
        p = (bid + ask) / 2 if ask > 0 and ask >= bid else last
        rows.append({"label": m.get("yes_sub_title") or m.get("subtitle") or m.get("ticker"),
                     "lo": m.get("floor_strike"), "hi": m.get("cap_strike"), "p": round(p, 4)})
    rows.sort(key=lambda r: (r["lo"] if r["lo"] is not None else -1))
    return {"source": "Kalshi", "title": e.get("title"), "date": (e.get("markets") or [{}])[0].get("close_time", "")[:10],
            "url": "https://kalshi.com/markets/kxaprpotus", "basis": "RealClearPolitics average",
            "expected": _expected(rows), "brackets": rows}


async def opinion() -> dict:
    async def load() -> dict:
        poly, kal = await asyncio.gather(_poly_approval(), _kalshi_approval(), return_exceptions=True)
        poly = poly if isinstance(poly, dict) else None
        kal = kal if isinstance(kal, dict) else None
        vals = [x["expected"] for x in (poly, kal) if x and x.get("expected") is not None]
        # The year ahead: how low / how high approval goes, priced as ladders.
        outlook = []
        for e in await _tag("approval"):
            t = e.get("title") or ""
            if re.match(r"How (low|high) will Trump's approval rating go in 2026", t):
                shaped = _shape(e)
                if shaped:
                    shaped["outcomes"].sort(key=lambda o: o["label"])
                    outlook.append(shaped)
        return {
            "approval": {"consensus": round(sum(vals) / len(vals), 1) if vals else None,
                         "spread": round(abs(vals[0] - vals[1]), 2) if len(vals) == 2 else None,
                         "sources": [x for x in (poly, kal) if x]},
            "outlook": outlook,
            "updated": time.time(),
        }

    return await cached("pm:opinion", 120, load, {"approval": {"consensus": None, "sources": []}, "outlook": []})


# ── Approval over time: settled weekly values and this week's live implied value ──
#
# Both exchanges settle on the same number — the RealClearPolling average (approve) —
# so the settled history is the real approval series, confirmed twice; this week's line
# is each exchange's probability-weighted expectation, hour by hour.

def _value_of(label: str) -> float | None:
    """A settled bracket or exact value → one number: '39.7 to 39.9' → 39.8, '38.9' → 38.9, '42.5+' → 42.7."""
    lo, hi = _bracket(label)
    if lo is not None and hi is not None:
        return round((lo + hi) / 2, 2)
    if lo is not None:
        return round(lo + 0.2, 2)
    if hi is not None:
        return round(hi - 0.2, 2)
    return None


async def _poly_settled() -> list[list]:
    from datetime import datetime as _dt

    rows: dict[str, list] = {}
    for offset in (0, 500):
        page = await _json(f"{GAMMA}/events", {"tag_slug": "approval", "closed": "true", "limit": "500",
                                               "offset": str(offset), "order": "endDate", "ascending": "false"})
        for e in page or []:
            m = re.match(r"Trump approval rating on ([A-Za-z]+) (\d{1,2})\?", e.get("title") or "")
            if not m or m.group(1).lower() not in _MONTHS:
                continue
            won = [x for x in e.get("markets") or [] if _prices(x) and _prices(x)[0] >= 0.99]
            if not won:
                continue
            end = (e.get("endDate") or "")[:10]
            year = int(end[:4]) if end else _dt.now().year
            month = _MONTHS[m.group(1).lower()]
            if end and month == 12 and end[5:7] == "01":
                year -= 1
            day = f"{year}-{month:02d}-{int(m.group(2)):02d}"
            v = _value_of(_label(won[0]))
            if v is not None:
                ts = int(_dt.strptime(day + " 21:00", "%Y-%m-%d %H:%M").timestamp())
                rows[day] = [ts, v, _label(won[0])]
        if not page or len(page) < 500:
            break
    return [rows[k] for k in sorted(rows)]


async def _kalshi_settled() -> list[list]:
    from datetime import datetime as _dt

    rows: dict[str, list] = {}
    cursor = ""
    for _ in range(6):
        params = {"series_ticker": "KXAPRPOTUS", "status": "settled", "limit": "1000"}
        if cursor:
            params["cursor"] = cursor
        page = await _json(f"{KALSHI}/markets", params)
        for mk in page.get("markets") or []:
            exp, close = mk.get("expiration_value"), (mk.get("close_time") or "")[:19]
            if not exp or not close:
                continue
            v = _value_of(str(exp)) if not re.fullmatch(r"\d+(\.\d+)?", str(exp)) else float(exp)
            if v is not None:
                ts = int(_dt.fromisoformat(close.replace("Z", "") + "+00:00").timestamp())
                rows[mk["event_ticker"]] = [ts, round(v, 2), str(exp)]
        cursor = page.get("cursor") or ""
        if not cursor:
            break
    return sorted(rows.values())


def _implied_series(brackets: list[dict], histories: list[list[list[float]]]) -> list[list[float]]:
    """Per-hour expected value from each bracket's price path (last price at or before each hour)."""
    stamps = sorted({int(t) // 3600 * 3600 for h in histories for t, _ in h})
    out: list[list[float]] = []
    idx = [0] * len(histories)
    last = [None] * len(histories)
    for t in stamps:
        for i, h in enumerate(histories):
            while idx[i] < len(h) and h[idx[i]][0] <= t + 3599:
                last[i] = h[idx[i]][1]
                idx[i] += 1
        if any(x is None for x in last):
            continue
        rows = [{**b, "p": float(p)} for b, p in zip(brackets, last)]
        e = _expected(rows)
        if e is not None:
            out.append([t, e])
    return out


async def _poly_live() -> list[list[float]]:
    cur = await _poly_approval()
    if not cur:
        return []
    brackets = [b for b in cur["brackets"] if b.get("token")]
    hist = await asyncio.gather(*(history(b["token"], "1w") for b in brackets))
    return _implied_series(brackets, [[[r[0], r[1]] for r in h] for h in hist])


async def _kalshi_live() -> list[list[float]]:
    data = await _json(f"{KALSHI}/events", {"status": "open", "limit": "3", "with_nested_markets": "true",
                                            "series_ticker": "KXAPRPOTUS"})
    events = sorted(data.get("events") or [], key=lambda e: e.get("event_ticker") or "")
    if not events:
        return []
    mks = events[0].get("markets") or []
    now = int(time.time())

    async def candles(mk: dict) -> list[list[float]]:
        try:
            d = await _json(f"{KALSHI}/series/KXAPRPOTUS/markets/{mk['ticker']}/candlesticks",
                            {"start_ts": str(now - 7 * 86400), "end_ts": str(now), "period_interval": "60"})
        except Exception:  # noqa: BLE001 — one missing bracket only thins the line
            return []
        out = []
        for c in d.get("candlesticks") or []:
            bid = _f((c.get("yes_bid") or {}).get("close_dollars"))
            ask = _f((c.get("yes_ask") or {}).get("close_dollars"))
            px = (bid + ask) / 2 if ask > 0 and ask >= bid else _f((c.get("price") or {}).get("close_dollars"))
            out.append([int(c["end_period_ts"]), px])
        return out

    brackets = [{"lo": m.get("floor_strike"), "hi": m.get("cap_strike"), "p": 0.0} for m in mks]
    hist = await asyncio.gather(*(candles(m) for m in mks))
    keep = [(b, h) for b, h in zip(brackets, hist) if h]
    if not keep:
        return []
    return _implied_series([b for b, _ in keep], [h for _, h in keep])


async def opinion_history() -> dict:
    async def settled() -> dict:
        poly, kal = await asyncio.gather(_poly_settled(), _kalshi_settled(), return_exceptions=True)
        return {"polymarket": poly if isinstance(poly, list) else [], "kalshi": kal if isinstance(kal, list) else []}

    async def live() -> dict:
        poly, kal = await asyncio.gather(_poly_live(), _kalshi_live(), return_exceptions=True)
        return {"polymarket": poly if isinstance(poly, list) else [], "kalshi": kal if isinstance(kal, list) else []}

    s, lv = await asyncio.gather(cached("pm:appr:settled", 3600, settled, {"polymarket": [], "kalshi": []}),
                                 cached("pm:appr:live", 900, live, {"polymarket": [], "kalshi": []}))
    return {"basis": "RealClearPolling average · approve", "settled": s, "live": lv, "updated": time.time()}
