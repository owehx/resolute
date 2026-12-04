"""Offices. Every advisor runs an office with its own signature tools.

A tool is not a chat. Each one is a job a President would actually hand that
office ("prep my call with the Prime Minister", "can I legally do this?",
"what does it cost?") and returns a structured document of a known KIND that
the frontend lays out in a form made for it: a call sheet, an escalation ladder,
a legal ruling, a cost score.
"""

from __future__ import annotations

import asyncio
import json
import re
from collections.abc import AsyncIterator
from dataclasses import asdict, dataclass

from .. import store
from ..llm import LLMError, engine_name, get_provider
from . import briefing
from .roster import BY_ID

# ── What each kind of document looks like ────────────────────────────────────

KINDS: dict[str, str] = {
    "callsheet": """{"counterpart": str, "objective": str, "opener": str,
 "their_asks": [str], "our_asks": [str], "landmines": [str],
 "if_they_push": [{"they_say": str, "you_say": str}], "close": str}""",
    "ladder": """{"situation": str,
 "rungs": [{"level": int 1-5, "action": str, "signal_sent": str, "risk": "low"|"medium"|"high", "reversible": bool}],
 "recommended_level": int, "why": str, "tripwires": [str]}""",
    "ruling": """{"question": str, "verdict": "YES"|"YES, BUT"|"NO", "headline": str,
 "authority": [{"source": str, "says": str}], "litigation_risk": int 0-100,
 "likely_challengers": [str], "safer_path": [str], "precedent": [str]}""",
    "estimate": """{"subject": str, "bottom_line": str,
 "known": [str], "assessed": [{"claim": str, "confidence": "low"|"moderate"|"high"}],
 "unknown": [str], "watch_for": [str]}""",
    "score": """{"proposal": str, "headline_cost": str, "per_household": str,
 "lines": [{"item": str, "cost": str, "note": str}], "who_pays": str,
 "congress_odds": int 0-100, "offsets": [str], "verdict": str}""",
    "kitchen": """{"proposal": str, "headline": str,
 "impacts": [{"item": str, "direction": "up"|"down"|"flat", "size": str, "who_feels_it": str}],
 "winners": [str], "losers": [str], "the_line": str}""",
    "triage": """{"headline": str,
 "places": [{"place": str, "threat": str, "severity": int 1-5, "people": str, "do_now": str, "owner": str}],
 "pre_position": [str]}""",
    "signals": """{"headline": str,
 "signals": [{"name": str, "status": "green"|"amber"|"red", "reading": str, "meaning": str}],
 "actions": [str]}""",
    "explainer": """{"topic": str, "sixty_seconds": str, "analogy": str,
 "why_it_matters_to_you": [str], "the_decision": str, "ask_next": [str]}""",
    "briefing": """{"event": str, "opening_statement": str,
 "questions": [{"q": str, "from": str, "answer": str, "avoid": str}], "if_cornered": str}""",
    "post": """{"draft": str, "versions": [{"label": str, "text": str}], "why": str}""",
    "options": """{"decision": str,
 "options": [{"name": str, "what": str, "upside": str, "downside": str, "readiness": str}],
 "recommend": str, "red_lines": [str]}""",
}


@dataclass(frozen=True)
class Tool:
    id: str
    label: str
    pitch: str        # one line under the button
    kind: str
    ask: str          # what the office is told to do with the President's input
    placeholder: str
    example: str
    needs_input: bool = True


OFFICE_TOOLS: dict[str, list[Tool]] = {
    "state": [
        Tool("call", "Prep my call", "A call sheet: their asks, our asks, landmines, the opener.", "callsheet",
             "Prepare a call sheet for the President's phone call described below.",
             "Who are you calling, and about what?", "Call with the President of Mexico about fentanyl and tariffs"),
        Tool("read", "Read the room", "Where every key country stands on an issue.", "estimate",
             "Assess where the key foreign governments stand on this issue and why.",
             "Issue", "Allies' reaction to new chip export controls"),
    ],
    "nsa": [
        Tool("ladder", "Escalation options", "Five rungs from quiet to maximum, with the signal each sends.", "ladder",
             "Lay out an escalation ladder of responses for this situation.",
             "The situation", "Iranian proxies strike a U.S. base in Syria"),
        Tool("options", "Decision options", "Three to four real options, ready to choose.", "options",
             "Give the President clean options for this national-security decision.",
             "The decision", "Whether to send air defenses to Taiwan this year"),
    ],
    "defense": [
        Tool("posture", "Force options", "What we can move, how fast, and what it costs readiness.", "options",
             "Give force-posture options for this mission: units, timelines, readiness cost.",
             "Mission", "Protect shipping in the Red Sea"),
        Tool("ladder", "Escalation ladder", "Military rungs, from posture to strike.", "ladder",
             "Lay out a military escalation ladder for this situation.",
             "Situation", "Chinese coast guard blockades a Philippine outpost"),
    ],
    "treasury": [
        Tool("score", "What does it cost?", "A dollar score, per household, and how to pay for it.", "score",
             "Score the fiscal cost of this proposal against the live Treasury data.",
             "Proposal", "No tax on overtime pay"),
        Tool("markets", "Market check", "How markets, rates and the dollar would react.", "signals",
             "Give a market-reaction read on this: bonds, the dollar, equities, borrowing costs.",
             "Move you're considering", "Announce 25% tariffs on EU autos"),
    ],
    "nec": [
        Tool("kitchen", "Kitchen-table test", "What it does to groceries, gas, rent and paychecks.", "kitchen",
             "Run the kitchen-table test: what does this do to a family's costs and paycheck?",
             "Policy", "A 10% tariff on all imports"),
        Tool("jobs", "Jobs read", "The labor market, in plain words.", "signals",
             "Read the labor market and prices right now and what they mean for the President.",
             "", "", needs_input=False),
    ],
    "dhs": [
        Tool("triage", "Who needs help now?", "Places ranked by danger, with what to do in the next 24h.", "triage",
             "Rank the places in the United States that need federal help right now, from the live data.",
             "", "", needs_input=False),
        Tool("plan", "Response plan", "Pre-position, declare, deploy — for a specific threat.", "triage",
             "Build a federal response plan for this threat, place by place.",
             "Threat", "Category 4 hurricane, landfall near Tampa in 72 hours"),
    ],
    "dni": [
        Tool("estimate", "What do we actually know?", "Known vs assessed vs unknown, with confidence.", "estimate",
             "Give an intelligence estimate: separate what is known from what is assessed, with confidence.",
             "Subject", "North Korea's next missile test"),
        Tool("cyber", "Cyber threat read", "What attackers are exploiting this month.", "signals",
             "Read the cyber threat picture from the CISA exploited-vulnerabilities data.",
             "", "", needs_input=False),
    ],
    "counsel": [
        Tool("ruling", "Can I legally do this?", "A ruling: authority, litigation risk, the safer path.", "ruling",
             "Rule on whether the President has the legal authority to do this.",
             "What you want to do", "End birthright citizenship by executive order"),
        Tool("eo", "Review an executive order", "Will it survive court?", "ruling",
             "Review this executive order idea for legal durability and litigation risk.",
             "The order", "An executive order pausing offshore wind permits"),
    ],
    "energy": [
        Tool("grid", "Grid & fuel outlook", "Storms, fires, space weather and the grid.", "signals",
             "Give the grid and fuel outlook from the live data: storms, wildfires, geomagnetic activity, alerts.",
             "", "", needs_input=False),
        Tool("kitchen", "Gas price test", "What a move does at the pump.", "kitchen",
             "Run the pump-price test: what does this do to gasoline, diesel and power bills?",
             "Move", "Release 30 million barrels from the Strategic Petroleum Reserve"),
    ],
    "hhs": [
        Tool("risk", "Public-health risk", "Where health is at risk right now, from the live data.", "triage",
             "Rank the public-health risks in the U.S. right now: weather, smoke, outbreaks, hospitals.",
             "", "", needs_input=False),
        Tool("explain", "Explain it to me", "Sixty seconds on a health issue, and the decision in it.", "explainer",
             "Explain this health issue to the President in sixty seconds and name the decision in it.",
             "Topic", "Bird flu in dairy cattle"),
    ],
    "ostp": [
        Tool("explain", "Explain it in 60 seconds", "Any technology, plainly, with the decision inside it.", "explainer",
             "Explain this technology to the President in sixty seconds and name the decision in it.",
             "Technology", "Quantum computers breaking encryption"),
        Tool("ai", "AI & cyber signals", "Where the tech race and the threats stand.", "signals",
             "Read the AI, semiconductor and cyber picture from the live data.",
             "", "", needs_input=False),
    ],
    "omb": [
        Tool("score", "Score it", "Cost, offsets and whether Congress funds it.", "score",
             "Score this proposal: ten-year cost, offsets, and the odds Congress funds it.",
             "Proposal", "Rebuild the air-traffic-control system"),
        Tool("cuts", "Find the money", "Offsets to pay for something, ranked by pain.", "options",
             "Find offsets to pay for this, as options ranked from least to most politically painful.",
             "What needs paying for", "$50 billion for border security"),
    ],
    "comms": [
        Tool("post", "Write the post", "Three versions, from measured to full send.", "post",
             "Write a social post for the President about this, in his own voice: punchy, first person.",
             "What it's about", "Today's jobs report"),
        Tool("presser", "Prep the presser", "The hardest questions, the answers, what not to say.", "briefing",
             "Prepare the President for a press conference on this: the hardest questions and the answers.",
             "Event", "Press conference on the new tariff package"),
    ],
}


def office(aid: str) -> dict:
    a = BY_ID[aid]
    return {"advisor": a.public(), "tools": [asdict(t) for t in OFFICE_TOOLS.get(aid, [])]}


def _system(aid: str, tool: Tool, today: str) -> str:
    a = BY_ID[aid]
    return f"""You are the {a.name} ({a.office}), working for the President of the United States. Today is {today}.
Your mandate: {a.mandate}
How you work: {a.lens}

The President has handed your office a job. {tool.ask}

Ground everything in the live briefing when it is relevant. Never invent statistics, quotes,
polls, statutes or case names you are not sure exist; if a number is an estimate, say so in the
text ("roughly", "on the order of"). Be concrete and decisive. Plain words; the President reads
this in ninety seconds.

Write for a screen, not a page: every headline, cost, verdict or "per household" field is a SHORT
figure or phrase (under 12 words, e.g. "$250B over 10 years", "About $1,100 a year"); list items stay
under 22 words; caveats go in the "note"/"why" fields, never in a headline field.

Reply with ONE JSON object and nothing else — no prose, no code fence — in exactly this shape:
{KINDS[tool.kind]}"""


def parse_json(text: str) -> dict:
    t = text.strip()
    t = re.sub(r"^```(?:json)?\s*|\s*```$", "", t)
    start, end = t.find("{"), t.rfind("}")
    if start < 0 or end < 0:
        raise ValueError("no JSON object in reply")
    return json.loads(t[start:end + 1])


async def run_tool(aid: str, tool_id: str, text: str, today: str) -> AsyncIterator[dict]:
    tool = next(t for t in OFFICE_TOOLS[aid] if t.id == tool_id)
    provider = get_provider()
    snap = await briefing.snapshot()
    a = BY_ID[aid]
    prompt = (f"THE PRESIDENT'S REQUEST\n{text or '(none — work from the live data)'}\n\n"
              f"LIVE BRIEFING FOR YOUR OFFICE\n{briefing.for_advisor(a, snap)}")
    yield {"type": "session", "provider": engine_name(provider), "kind": tool.kind}
    raw = ""
    try:
        async for delta in provider.stream(_system(aid, tool, today), prompt):
            raw += delta
            yield {"type": "progress", "chars": len(raw)}
    except LLMError as exc:
        yield {"type": "error", "error": str(exc)}
        return
    try:
        kind, data = tool.kind, parse_json(raw)
    except (ValueError, json.JSONDecodeError):
        kind, data = "text", {"text": raw}
    doc = store.save_document(aid, tool_id, text, kind, data)
    yield {"type": "result", "kind": kind, "data": data, "id": doc}


# ── Before you post ──────────────────────────────────────────────────────────

REVIEWERS = [
    ("comms", "How it lands with the public and the press, and a stronger version."),
    ("counsel", "Legal exposure: defamation, ongoing litigation, ethics, the Hatch Act, classified information."),
    ("treasury", "Market exposure: could this move stocks, bonds, the dollar or a company's share price?"),
    ("state", "Diplomatic exposure: which allies or adversaries react, and how."),
    ("nsa", "Security exposure: does it reveal plans, capabilities, or invite escalation?"),
]

_REVIEW_SHAPE = """{"verdict": "GO"|"CAUTION"|"STOP", "headline": str, "why": str,
 "fix": str, "rewrite": str (only if you would change the words; else "")}"""


async def post_check(draft: str, today: str) -> AsyncIterator[dict]:
    provider = get_provider()
    snap = await briefing.snapshot()
    yield {"type": "session", "provider": engine_name(provider), "reviewers": [r for r, _ in REVIEWERS]}
    queue: asyncio.Queue[dict | None] = asyncio.Queue()

    async def review(aid: str, lens: str) -> None:
        a = BY_ID[aid]
        system = (f"You are the {a.name} ({a.office}). Today is {today}. The President is about to post the "
                  f"text below on social media and wants your office's check BEFORE it goes out.\n"
                  f"Your lens: {lens}\nBe blunt and specific; the President has thirty seconds: headline under 14 "
                  f"words, why at most two short sentences, fix one sentence. Never invent "
                  f"facts. Reply with ONE JSON object only, no prose, no code fence:\n{_REVIEW_SHAPE}")
        prompt = f"THE DRAFT POST\n\"\"\"{draft}\"\"\"\n\nLIVE BRIEFING\n{briefing.for_advisor(a, snap)}"
        await queue.put({"type": "review_start", "id": aid})
        try:
            raw = await provider.complete(system, prompt)
            await queue.put({"type": "review", "id": aid, "data": parse_json(raw)})
        except (LLMError, ValueError, json.JSONDecodeError) as exc:
            await queue.put({"type": "review_error", "id": aid, "error": str(exc)})

    tasks = [asyncio.create_task(review(aid, lens)) for aid, lens in REVIEWERS]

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
