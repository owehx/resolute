"""Order Studio. The President states what an executive order should do; the studio

  1. finds precedent executive orders in the Federal Register (real, keyless API) and
     reads the authority clauses those orders actually cited,
  2. drafts the order in Federal Register style, grounded in those precedents and the
     live briefing,
  3. runs it through a gauntlet — Counsel, OMB, the executing agencies, Communications
     and a red team review it in parallel, each pointing at the section it means,
  4. redrafts it to answer the gauntlet, and
  5. keeps every order (drafts and signed) in the record.
"""

from __future__ import annotations

import asyncio
import json
import re
import time
import uuid
from collections.abc import AsyncIterator
from typing import Any

from .. import store
from ..data.cache import cached
from ..data.sources import client
from ..data.states import STATES
from ..llm import LLMError, engine_name, get_provider
from . import briefing
from .roster import BY_ID, CHIEF_OF_STAFF
from .wargame import parse_reply

FR = "https://www.federalregister.gov/api/v1/documents.json"

# ── Persistence (own table, same database) ───────────────────────────────────

_SCHEMA = """
CREATE TABLE IF NOT EXISTS orders (
    id         TEXT PRIMARY KEY,
    created_at REAL NOT NULL,
    updated_at REAL NOT NULL,
    title      TEXT NOT NULL,
    intent     TEXT NOT NULL,
    text       TEXT NOT NULL,
    versions   TEXT NOT NULL,      -- JSON [text, …] oldest first
    gauntlet   TEXT NOT NULL,      -- JSON {reviewer id: data}
    precedents TEXT NOT NULL,      -- JSON [precedent, …]
    signed_at  REAL
);
CREATE INDEX IF NOT EXISTS orders_updated ON orders(updated_at DESC);
"""
_ready = False


def _db() -> None:
    global _ready
    if not _ready:
        store.db().executescript(_SCHEMA)
        _ready = True


def _row(r: Any) -> dict:
    d = dict(r)
    for k in ("versions", "gauntlet", "precedents"):
        d[k] = json.loads(d[k]) if isinstance(d.get(k), str) else d.get(k)
    return d


def save(o: dict) -> dict:
    _db()
    now = time.time()
    oid = o.get("id") or uuid.uuid4().hex[:10]
    m = re.search(r"^\s*TITLE:\s*(.+)$", o.get("text") or "", re.MULTILINE)
    if m:  # the order's own title wins over whatever the client sent
        o = {**o, "title": m.group(1).strip()}
    existing = store._run("SELECT created_at FROM orders WHERE id = ?", (oid,))
    created = existing[0]["created_at"] if existing else now
    store._run(
        """INSERT OR REPLACE INTO orders (id, created_at, updated_at, title, intent, text, versions, gauntlet,
           precedents, signed_at) VALUES (?,?,?,?,?,?,?,?,?,?)""",
        (oid, created, now, (o.get("title") or "Untitled order")[:300], (o.get("intent") or "")[:3000],
         o.get("text") or "", json.dumps(o.get("versions") or []), json.dumps(o.get("gauntlet") or {}),
         json.dumps(o.get("precedents") or []), o.get("signed_at")),
    )
    return get(oid) or {}


def get(oid: str) -> dict | None:
    _db()
    rows = store._run("SELECT * FROM orders WHERE id = ?", (oid,))
    return _row(rows[0]) if rows else None


def listing(limit: int = 50) -> list[dict]:
    _db()
    rows = store._run("""SELECT id, created_at, updated_at, title, intent, signed_at,
                         json_array_length(versions) AS versions FROM orders
                         ORDER BY updated_at DESC LIMIT ?""", (limit,))
    return [dict(r) for r in rows]


def delete(oid: str) -> None:
    _db()
    store._run("DELETE FROM orders WHERE id = ?", (oid,))


# ── Precedents from the Federal Register ─────────────────────────────────────

_STOP = {"a", "an", "the", "and", "or", "of", "to", "in", "on", "for", "with", "by", "from", "at", "as", "is", "are", "be", "this", "that", "these", "those", "it", "its", "into", "over", "under", "about", "after", "before", "against", "between", "during", "without", "within", "upon", "per", "via", "all", "any", "each", "every", "new", "order", "orders", "executive", "president", "presidential", "federal", "government", "united", "states", "national", "america", "american", "require", "requires", "requiring", "direct", "directs", "directing", "make", "makes", "create", "creates", "establish", "establishes", "use", "should", "would", "will", "shall", "must", "can", "may", "our", "their", "his", "her", "they", "them", "we", "us", "i", "you", "more", "most", "less", "least", "than", "day", "days", "year", "years", "week", "weeks", "month", "months", "percent", "including", "such", "other", "also"}


def keywords(intent: str, n: int = 4) -> list[str]:
    words = re.findall(r"[A-Za-z][A-Za-z\-]{2,}", intent)
    out: list[str] = []
    for w in words:
        lw = w.lower()
        if lw in _STOP or lw in out:
            continue
        out.append(lw)
    # Longer, rarer words first: they find the right precedents.
    return sorted(out, key=lambda w: -len(w))[:n]


_AUTH = re.compile(r"By the authority vested in me[\s\S]{20,1200}?(?:hereby ordered|ordered as follows|it is hereby)",
                   re.IGNORECASE)
_SEC = re.compile(r"(?:Section|Sec\.)\s+(\d+)\.\s+([A-Z][^.]{2,80})\.")


async def _raw_text(url: str) -> str:
    async def load() -> str:
        resp = await client().get(url, headers={"Accept": "text/plain"})
        resp.raise_for_status()
        text = re.sub(r"<[^>]+>", "", resp.text)
        text = re.sub(r"\[\[Page \d+\]\]", "", text)
        return re.sub(r"\s+", " ", text)

    return await cached(f"fr:text:{url}", 24 * 3600, load, "")


async def _search(term: str, per_page: int = 8) -> list[dict]:
    async def load() -> list[dict]:
        params: list[tuple[str, str]] = [
            ("conditions[type][]", "PRESDOCU"),
            ("conditions[presidential_document_type][]", "executive_order"),
            ("conditions[term]", term), ("order", "relevance"), ("per_page", str(per_page)),
        ]
        for f in ("title", "executive_order_number", "signing_date", "html_url", "raw_text_url", "president",
                  "document_number"):
            params.append(("fields[]", f))
        resp = await client().get(FR, params=params)
        resp.raise_for_status()
        return resp.json().get("results") or []

    return await cached(f"fr:search:{term}:{per_page}", 6 * 3600, load, [])


async def search_terms(intent: str) -> list[str]:
    """The words a researcher would type into the Federal Register for this subject (fast model; else keywords)."""
    async def load() -> list[str]:
        raw = await asyncio.wait_for(get_provider().complete(
            "You help a White House researcher search the Federal Register for prior executive orders. Reply with "
            'JSON only: {"terms": [3 to 5 short subject terms, 1-2 words each, most specific first]}',
            intent, tier="fast"), 20)
        terms = [str(t).strip() for t in parse_reply(raw).get("terms", []) if str(t).strip()]
        if not terms:
            raise ValueError("no terms")
        return terms[:5]

    return await cached(f"fr:terms:{intent.lower()}", 24 * 3600, load, None) or keywords(intent, 4)


async def precedents(intent: str) -> dict:
    """Up to six precedent orders; the top three are read for their authority clauses."""
    terms = await search_terms(intent)
    words = keywords(intent, 4)
    quoted = [f'"{t}"' if " " in t else t for t in terms]
    # Any of the subject terms, relevance-ranked; then the intent's own words as a fallback. Deduplicated.
    seen: set[str] = set()
    results: list[dict] = []
    queries = [" | ".join(quoted)] + ([" ".join(words[:2]), " | ".join(words)] if words else [])
    query = ", ".join(terms)
    for q in queries:
        for r in await _search(q):
            key = r.get("document_number") or r.get("title")
            if key not in seen:
                seen.add(key)
                results.append(r)
        if len(results) >= 6:
            break
    out = []
    for r in results[:6]:
        out.append({
            "number": r.get("executive_order_number"), "title": r.get("title"),
            "date": r.get("signing_date"), "url": r.get("html_url"),
            "president": (r.get("president") or {}).get("name"), "raw": r.get("raw_text_url"),
            "authority": None, "sections": [],
        })

    async def read(p: dict) -> None:
        if not p.get("raw"):
            return
        try:
            text = await _raw_text(p["raw"])
        except Exception:  # noqa: BLE001 — a precedent we can't read is still a precedent
            return
        m = _AUTH.search(text)
        if m:
            p["authority"] = m.group(0)[:700]
        seen: list[str] = []
        for num, head in _SEC.findall(text):
            h = f"{num}. {head.strip()}"
            if h not in seen:
                seen.append(h)
        p["sections"] = seen[:10]

    await asyncio.gather(*(read(p) for p in out[:3]))
    for p in out:
        p.pop("raw", None)
    return {"query": query, "items": out}


def _precedent_text(items: list[dict]) -> str:
    if not items:
        return "No close precedent found in the Federal Register."
    lines = []
    for p in items[:6]:
        head = f"- EO {p.get('number') or '—'} ({p.get('date') or '—'}, {p.get('president') or '—'}): {p.get('title')}"
        if p.get("authority"):
            head += f"\n    Authority clause it used: \"{p['authority']}\""
        if p.get("sections"):
            head += f"\n    Its sections: {'; '.join(p['sections'][:8])}"
        lines.append(head)
    return "\n".join(lines)


# ── Live examples for the composer ───────────────────────────────────────────

async def examples() -> list[dict]:
    snap = await briefing.snapshot()
    out: list[dict] = []
    fema = (snap.get("fema") or {}).get("items") or []
    if fema:
        d = fema[0]
        state = STATES.get(d["state"], (d["state"],))[0]
        out.append({"label": f"{state} recovery", "source": "FEMA",
                    "intent": f"Direct a whole-of-government recovery surge for {state} after the "
                              f"{d['title'].title()}, with housing, debris and grant milestones at 30, 60 and "
                              f"90 days."})
    kev = (snap.get("cyber") or {}).get("items") or []
    if kev:
        v = kev[0]
        product = v["product"] if v["product"].lower().startswith(v["vendor"].lower()) else f"{v['vendor']} {v['product']}"
        out.append({"label": "Patch mandate", "source": "CISA",
                    "intent": f"Require every federal agency and critical-infrastructure contractor to patch "
                              f"{product} ({v['cve']}) within 7 days and report compliance to CISA."})
    fires = (snap.get("fires") or {}).get("items") or []
    if fires:
        f = fires[0]
        name = re.sub(r"^\d+\s*", "", f["name"]).title()
        state = STATES.get(f["state"], (f["state"],))[0]
        out.append({"label": "Wildfire surge", "source": "NIFC",
                    "intent": f"Mobilize federal firefighting, air support and evacuation assistance for the "
                              f"{name} Fire in {state} and fund state reimbursement."})
    lab = snap.get("labor") or {}
    gas = next((k for k in lab.get("kitchen") or [] if k.get("label") == "Gasoline"), None)
    if gas and gas.get("yoy") is not None:
        out.append({"label": "Gas price relief", "source": "BLS",
                    "intent": f"Lower gasoline prices (up {gas['yoy']}% in a year): temporary Jones Act "
                              f"waivers, an SPR exchange and an FTC price-gouging task force."})
    out += [
        {"label": "AI safety", "source": "Idea",
         "intent": "Require frontier AI developers who sell to the federal government to red-team models for "
                   "bio and cyber risk and report results to the Commerce Department."},
        {"label": "Drone defense", "source": "Idea",
         "intent": "Protect military bases and critical infrastructure from unauthorized drones."},
    ]
    return out[:6]


# ── Drafting ─────────────────────────────────────────────────────────────────

_FORMAT = """Write the order as plain text in exactly this layout (no markdown, no bullets, no bold):

TITLE: <the order's title in title case, under 14 words, no period>

By the authority vested in me as President by the Constitution and the laws of the United States of America, <including … — name only statutes you are certain exist and genuinely apply, with U.S.C. cites; if unsure, write [cite authority]>, and to <purpose>, it is hereby ordered:

Section 1. Purpose. <one or two paragraphs: the problem, grounded in the live facts provided>

Sec. 2. Policy. <one paragraph: "It is the policy of the United States to …">

Sec. 3. <Heading>. <operative text, with subsections on their own lines:>
(a) The Secretary of <…> shall, within <N> days of the date of this order, <…>.
(b) …
   (i) …

… more operative sections (Sec. 4, 5, …) assigning named agencies concrete tasks with deadlines, a definitions section if needed, and a reporting section …

Sec. N. General Provisions. (a) Nothing in this order shall be construed to impair or otherwise affect:
   (i) the authority granted by law to an executive department or agency, or the head thereof; or
   (ii) the functions of the Director of the Office of Management and Budget relating to budgetary, administrative, or legislative proposals.
(b) This order shall be implemented consistent with applicable law and subject to the availability of appropriations.
(c) This order is not intended to, and does not, create any right or benefit, substantive or procedural, enforceable at law or in equity by any party against the United States, its departments, agencies, or entities, its officers, employees, or agents, or any other person.

Use "Section 1." for the first section and "Sec. 2.", "Sec. 3." … after it. Each section heading ends with a period. Subsections (a), (b) and clauses (i), (ii) each start a new line. Do not add a signature block or date — the White House adds those."""


def _draft_system(today: str) -> str:
    return (f"You are the Staff Secretary's drafting office at the White House, drafting an executive order for "
            f"the President's signature. Today is {today}. Draft in the exact register and structure of orders "
            f"published in the Federal Register: precise, operative, agency-by-agency, with deadlines. Never "
            f"invent statutes, cases, figures or agencies; use the precedents' authority clauses as your model for "
            f"what authority looks like. Cite a live fact only if it bears directly on this order; never "
            f"shoehorn unrelated news. Aim for 500–800 words.\n\n"
            + _FORMAT)


async def _stream_text(system: str, prompt: str, tier: str = "deep") -> AsyncIterator[dict]:
    provider = get_provider()
    text = ""
    try:
        async for delta in provider.stream(system, prompt, tier=tier):  # type: ignore[arg-type]
            text += delta
            yield {"type": "draft_delta", "text": delta}
    except LLMError as exc:
        yield {"type": "error", "error": str(exc)}
        return
    text = clean_draft(text)
    title = re.search(r"^\s*TITLE:\s*(.+)$", text, re.MULTILINE)
    yield {"type": "draft_done", "text": text, "title": title.group(1).strip() if title else "Executive order"}


def clean_draft(text: str) -> str:
    """If the engine restarted mid-stream (it re-sends from the top), keep only the last complete draft."""
    starts = [m.start() for m in re.finditer(r"TITLE:", text)]
    if len(starts) > 1:
        text = text[starts[-1]:]
    return text.strip()


async def draft(intent: str, today: str) -> AsyncIterator[dict]:
    provider = get_provider()
    yield {"type": "session", "provider": engine_name(provider)}
    yield {"type": "phase", "phase": "precedents"}
    try:
        prec, snap = await asyncio.gather(precedents(intent), briefing.snapshot())
    except Exception as exc:  # noqa: BLE001 — drafting still works without precedents
        prec, snap = {"query": "", "items": [], "error": str(exc)}, await briefing.snapshot()
    yield {"type": "precedents", **prec}
    yield {"type": "phase", "phase": "drafting"}
    prompt = (f"WHAT THE PRESIDENT WANTS THIS ORDER TO DO\n{intent}\n\n"
              f"PRECEDENT EXECUTIVE ORDERS (Federal Register, most relevant first)\n{_precedent_text(prec['items'])}\n\n"
              f"LIVE FACTS (use only what is relevant)\n{briefing.full(snap)[:3500]}")
    async for e in _stream_text(_draft_system(today), prompt):
        yield e
    yield {"type": "done"}


async def revise(text: str, intent: str, findings: list[dict], today: str) -> AsyncIterator[dict]:
    provider = get_provider()
    yield {"type": "session", "provider": engine_name(provider)}
    yield {"type": "phase", "phase": "revising"}
    fixes = "\n".join(f"- [{f.get('from', 'review')}] " + (f"Sec. {f['section']}: " if f.get("section") else "")
                      + str(f.get("fix", ""))[:400] for f in findings[:24])
    prompt = (f"THE PRESIDENT'S INTENT\n{intent}\n\nTHE CURRENT DRAFT\n{text}\n\n"
              f"THE GAUNTLET'S FIXES — address every one that strengthens the order; keep what already works, keep "
              f"the section numbering stable where you can, and keep the same layout\n{fixes}\n\n"
              f"Return the complete revised order.")
    async for e in _stream_text(_draft_system(today), prompt):
        yield e
    yield {"type": "done"}


# ── The gauntlet ─────────────────────────────────────────────────────────────

_FIXES = '"fixes": [{"section": int, "fix": str (one concrete edit, under 30 words)}]'

REVIEWERS: list[dict[str, str]] = [
    {"id": "counsel", "advisor": "counsel", "label": "Legal durability",
     "brief": "Judge whether this order survives in court: is each claimed authority real and sufficient, where "
              "does it exceed executive power, who sues first and where.",
     "shape": '{"verdict": "DURABLE"|"VULNERABLE"|"LIKELY ENJOINED", "headline": str (under 12 words), '
              '"litigation_risk": int 0-100, "likely_challengers": [str], "weakest_section": int, '
              '"authority_check": [{"claim": str, "status": "solid"|"shaky"|"missing", "section": int}], '
              + _FIXES + "}"},
    {"id": "omb", "advisor": "omb", "label": "Cost",
     "brief": "Score what this order costs to carry out, who pays, and whether it needs Congress to fund it.",
     "shape": '{"cost_headline": str (e.g. "$1.2B over 2 years"), "per_year": str, "who_pays": str, '
              '"needs_congress": bool, "lines": [{"item": str, "cost": str, "section": int}], ' + _FIXES + "}"},
    {"id": "agencies", "advisor": "cos", "label": "Execution",
     "brief": "Map every agency this order tasks: what it must do, by when, and whether it can actually deliver "
              "on that timeline with its current people and money.",
     "shape": '{"headline": str, "agencies": [{"agency": str, "task": str (under 16 words), "deadline_days": int, '
              '"readiness": "ready"|"strained"|"not ready", "section": int}], ' + _FIXES + "}"},
    {"id": "comms", "advisor": "comms", "label": "Public reaction",
     "brief": "Predict how this lands: the headline the press writes tomorrow, and how each group reacts.",
     "shape": '{"press_headline": str (a newspaper headline, under 14 words), "best_line": str (the President\'s '
              'one-line case), "reactions": [{"group": str, "reaction": str (under 14 words), "sentiment": int -2..2}], '
              + _FIXES + "}"},
    {"id": "redteam", "advisor": "dni", "label": "Red team",
     "brief": "Attack the order the way its strongest opponents will: political, legal, practical and foreign "
              "angles. Be ruthless and specific.",
     "shape": '{"headline": str, "attacks": [{"who": str, "attack": str (under 22 words), '
              '"severity": "low"|"medium"|"high", "section": int}], ' + _FIXES + "}"},
]


def _reviewer_meta(r: dict) -> dict:
    a = BY_ID.get(r["advisor"]) or CHIEF_OF_STAFF
    return {"id": r["id"], "label": r["label"], "advisor": a.id, "person": a.person, "title": a.name,
            "color": a.color}


async def gauntlet(text: str, intent: str, today: str) -> AsyncIterator[dict]:
    provider = get_provider()
    yield {"type": "session", "provider": engine_name(provider), "reviewers": [_reviewer_meta(r) for r in REVIEWERS]}
    queue: asyncio.Queue[dict | None] = asyncio.Queue()

    async def review(r: dict) -> None:
        a = BY_ID.get(r["advisor"]) or CHIEF_OF_STAFF
        system = (f"You are {a.person}, {a.name} ({a.office}). Today is {today}. The President is about to sign the "
                  f"executive order below and wants your office's review first. {r['brief']} Be blunt, specific "
                  f"and fair; point each finding at the section number it concerns (0 if the whole order). Never "
                  f"invent statutes, cases or figures; estimates say 'roughly'. Lists: 2–5 items. Reply with ONE "
                  f"JSON object only, no prose, no code fence:\n{r['shape']}")
        prompt = f"THE PRESIDENT'S INTENT\n{intent}\n\nTHE DRAFT ORDER\n{text}"
        await queue.put({"type": "reviewer_start", "id": r["id"]})
        last = ""
        for _attempt in range(2):
            try:
                raw = await provider.complete(system, prompt)
                await queue.put({"type": "reviewer", "id": r["id"], "data": parse_reply(raw)})
                return
            except (LLMError, ValueError, json.JSONDecodeError) as exc:
                last = str(exc)
        await queue.put({"type": "reviewer_error", "id": r["id"], "error": last[:300]})

    tasks = [asyncio.create_task(review(r)) for r in REVIEWERS]

    async def close() -> None:
        await asyncio.gather(*tasks, return_exceptions=True)
        await queue.put(None)

    closer = asyncio.create_task(close())
    try:
        while (event := await queue.get()) is not None:
            yield event
    finally:
        for t in (*tasks, closer):
            t.cancel()
    yield {"type": "done"}
