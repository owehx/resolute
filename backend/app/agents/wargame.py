"""The war game. A crisis plays forward turn by turn: the World (an AI game master)
sets the scene from a scenario and today's live data, the council proposes three
courses of action, the President picks one (or writes their own), and the World
answers with what that choice caused — adversaries move, markets react, approval and
tension shift. After the last turn the World writes an after-action report.

Stateless on the server: the browser sends the whole game so far with each move.
"""

from __future__ import annotations

import json
import re
from collections.abc import AsyncIterator
from typing import Any

from ..llm import LLMError, Tier, engine_name, get_provider
from . import briefing
from .roster import ADVISORS, BY_ID

SCENARIOS: dict[str, dict[str, str]] = {
    "taiwan": {"title": "Taiwan Strait quarantine", "icon": "ship",
               "brief": "China's coast guard declares a 'customs quarantine' around Taiwan and begins boarding "
                        "cargo ships bound for Kaohsiung. No shots fired yet. Two U.S.-flagged vessels are in the zone."},
    "grid": {"title": "Grid cyberattack", "icon": "zap",
             "brief": "Ransomware has taken down the control systems of a regional grid operator serving 4 million "
                      "people in a winter cold snap. Forensics point at a state-backed group; a ransom note demands $50M."},
    "hurricane": {"title": "Category 5 on Miami", "icon": "wind",
                  "brief": "A Category 5 hurricane is 60 hours from landfall near Miami. Evacuation of 2.7 million "
                           "people would be the largest in U.S. history; models still disagree on the final track."},
    "banks": {"title": "Bank run", "icon": "landmark",
              "brief": "A viral rumor triggers a run on three large regional banks; $90B in deposits leaves in 36 hours. "
                       "Futures are down 4% overnight and a fourth bank has asked the Fed for emergency liquidity."},
    "pandemic": {"title": "H5N1 jumps to humans", "icon": "biohazard",
                 "brief": "CDC confirms sustained human-to-human transmission of H5N1 in two U.S. cities: 140 cases, "
                          "9 deaths. Vaccine stockpiles cover 10 million people."},
    "embassy": {"title": "Embassy under siege", "icon": "building",
                "brief": "Armed protesters breach the outer wall of a U.S. embassy in a Middle Eastern capital. "
                         "170 Americans are inside; the host government says it cannot guarantee their safety."},
}

# No comments inside the shape: a model that copies "// ..." produces JSON that will not parse.
_TURN_SHAPE = """{
 "title": str,
 "clock": str,
 "headline": str,
 "situation": str,
 "consequence": str,
 "location": {"name": str, "lat": float, "lon": float},
 "events": [{"actor": str, "text": str}],
 "council": [{"advisor": str, "quote": str}],
 "indicators": {"approval": int, "markets": float, "tension": int, "casualties": int, "cost_bn": float, "allies": int},
 "options": [{"id": "A", "label": str, "what": str, "proposed_by": str, "risk": "low"|"medium"|"high"}],
 "status": "ongoing"|"resolved"|"catastrophe"
}"""

_FIELDS = """Fields:
- title: a short name for the crisis (under 6 words); keep it the same every turn
- clock: in-world time, e.g. "Day 1 · 06:00 ET"
- headline: under 12 words, like a news banner
- situation: 2–3 sentences, the state of play right now
- consequence: what the President's last decision caused, 1–3 sentences ("" on the first turn)
- location: where the crisis is centred, with real coordinates
- events: 2–4 things that just happened; at least one is an adversary's or a third party's move
- council: 2–3 advisors react in first person, under 25 words each; "advisor" is an id from the list below
- options: exactly three (ids "A", "B", "C"); "label" under 7 words, "what" one sentence"""

_RULES = """Indicators are cumulative state, not deltas:
- approval: the President's approval, 0–100 (start near 42 unless the data says otherwise)
- markets: S&P 500 change in % since the crisis began (e.g. -3.4)
- tension: risk of escalation to open conflict or systemic collapse, 0–100
- casualties: total deaths so far attributable to the crisis
- cost_bn: total federal cost so far, in billions of dollars
- allies: how firmly allies stand with the United States, 0–100

Be a fair, hard game master: good choices help but rarely solve everything; bad or timid choices have real
costs; adversaries are smart and act in their own interest; markets and the public react the way they
actually would. Stay plausible and specific (agencies, units, places, legal authorities). Every option is a
real choice with a downside, never one obviously right answer. Advisor ids (for "advisor" and
"proposed_by"): {ids}.
The crisis is fiction played against real-world conditions: never put invented quotes in real people's mouths.
Refer to the player as "the President" or "you", never with gendered pronouns."""


def _system(today: str) -> str:
    ids = ", ".join(f"{a.id} ({a.name})" for a in ADVISORS)
    return (f"You are THE WORLD, the game master of a crisis simulation played by the President of the "
            f"United States and the White House advisory council. Today is {today}.\n\n"
            + _FIELDS + "\n\n" + _RULES.replace("{ids}", ids)
            + "\n\nReply with ONE JSON object and nothing else (no prose, no code fence, no comments), "
              f"in exactly this shape:\n{_TURN_SHAPE}")


def _report_system(today: str) -> str:
    return (f"You are the after-action review board for a White House crisis simulation. Today is {today}. "
            "Grade the President's handling of the crisis honestly, the way a war college would: weigh lives, "
            "cost, alliances, escalation risk and public trust against how hard the crisis was. Reply with ONE "
            'JSON object only (no prose, no code fence): {"grade": "A"|"B"|"C"|"D"|"F", "verdict": str, '
            '"went_right": [str], "went_wrong": [str], "turning_point": str, "counterfactual": str, '
            '"lesson": str}. verdict is one sentence; the lists hold 2–3 items under 25 words each; '
            "turning_point names the decision that mattered most; counterfactual says what a different call "
            "would likely have changed; lesson is one sentence a future President should remember. Refer to "
            'the player as "the President" or "you", never with gendered pronouns.')


# ── Reading the World's reply ────────────────────────────────────────────────

def _strip_comments(text: str) -> str:
    """Drop // line comments outside strings, so a reply that copied them still parses."""
    out, in_str, esc, i = [], False, False, 0
    while i < len(text):
        c = text[i]
        if in_str:
            out.append(c)
            esc = (c == "\\") and not esc
            if c == '"' and not esc:
                in_str = False
            elif c != "\\":
                esc = False
        elif c == '"':
            in_str = True
            out.append(c)
        elif c == "/" and text[i + 1:i + 2] == "/":
            while i < len(text) and text[i] != "\n":
                i += 1
            continue
        else:
            out.append(c)
        i += 1
    return "".join(out)


def parse_reply(text: str) -> dict[str, Any]:
    t = re.sub(r"^```(?:json)?\s*|\s*```$", "", text.strip())
    start, end = t.find("{"), t.rfind("}")
    if start < 0 or end < 0:
        raise ValueError("no JSON object in reply")
    t = t[start:end + 1]
    try:
        return json.loads(t)
    except json.JSONDecodeError:
        t = _strip_comments(t)
        t = re.sub(r",\s*([}\]])", r"\1", t)  # trailing commas
        return json.loads(t)


def _num(v: Any, default: float = 0.0) -> float:
    if isinstance(v, (int, float)):
        return float(v)
    if isinstance(v, str):
        m = re.search(r"-?\d+(?:\.\d+)?", v.replace(",", ""))
        if m:
            return float(m.group())
    return default


def _clamp(v: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, v))


def normalize_turn(d: dict[str, Any], prev: dict[str, Any] | None = None) -> dict[str, Any]:
    """Make every field the UI draws present and sane, whatever the model returned."""
    base = (prev or {}).get("indicators") or {}
    ind = d.get("indicators") or {}
    indicators = {
        "approval": round(_clamp(_num(ind.get("approval"), base.get("approval", 42)), 0, 100)),
        "markets": round(_clamp(_num(ind.get("markets"), base.get("markets", 0)), -60, 60), 1),
        "tension": round(_clamp(_num(ind.get("tension"), base.get("tension", 50)), 0, 100)),
        "casualties": max(0, round(_num(ind.get("casualties"), base.get("casualties", 0)))),
        "cost_bn": max(0.0, round(_num(ind.get("cost_bn"), base.get("cost_bn", 0)), 1)),
        "allies": round(_clamp(_num(ind.get("allies"), base.get("allies", 60)), 0, 100)),
    }
    loc = d.get("location") or {}
    prev_loc = (prev or {}).get("location") or {}
    location = {
        "name": str(loc.get("name") or prev_loc.get("name") or "Washington, D.C."),
        "lat": _clamp(_num(loc.get("lat"), prev_loc.get("lat", 38.9)), -90, 90),
        "lon": _clamp(_num(loc.get("lon"), prev_loc.get("lon", -77.04)), -180, 180),
    }
    options = []
    for i, o in enumerate((d.get("options") or [])[:3]):
        if not isinstance(o, dict):
            continue
        who = str(o.get("proposed_by") or "").strip().lower()
        options.append({
            "id": "ABC"[len(options)] if len(options) < 3 else str(o.get("id") or i),
            "label": str(o.get("label") or f"Option {'ABC'[i]}"),
            "what": str(o.get("what") or ""),
            "proposed_by": who if who in BY_ID else "nsa",
            "risk": o.get("risk") if o.get("risk") in ("low", "medium", "high") else "medium",
        })
    council = []
    for c in (d.get("council") or [])[:3]:
        if isinstance(c, dict) and c.get("quote"):
            who = str(c.get("advisor") or "").strip().lower()
            council.append({"advisor": who if who in BY_ID else "cos", "quote": str(c["quote"])})
    events = [{"actor": str(e.get("actor") or "Wire"), "text": str(e.get("text") or "")}
              for e in (d.get("events") or [])[:4] if isinstance(e, dict) and e.get("text")]
    status = d.get("status") if d.get("status") in ("ongoing", "resolved", "catastrophe") else "ongoing"
    return {
        "title": str(d.get("title") or (prev or {}).get("title") or "The crisis"),
        "clock": str(d.get("clock") or ""),
        "headline": str(d.get("headline") or ""),
        "situation": str(d.get("situation") or ""),
        "consequence": str(d.get("consequence") or ""),
        "location": location,
        "events": events,
        "council": council,
        "indicators": indicators,
        "options": options,
        "status": status,
    }


def normalize_report(d: dict[str, Any]) -> dict[str, Any]:
    grade = str(d.get("grade") or "C").strip().upper()[:1]
    lists = {k: [str(x) for x in (d.get(k) or []) if x][:3] for k in ("went_right", "went_wrong")}
    return {
        "grade": grade if grade in "ABCDF" else "C",
        "verdict": str(d.get("verdict") or ""),
        **lists,
        "turning_point": str(d.get("turning_point") or ""),
        "counterfactual": str(d.get("counterfactual") or ""),
        "lesson": str(d.get("lesson") or ""),
    }


def _history_text(turns: list[dict]) -> str:
    out = []
    for i, t in enumerate(turns, 1):
        ind = t.get("indicators", {})
        out.append(f"TURN {i} ({t.get('clock', '')}): {t.get('headline', '')}\n{t.get('situation', '')}\n"
                   + (f"Consequence of the last decision: {t['consequence']}\n" if t.get("consequence") else "")
                   + f"Indicators: {json.dumps(ind)}\n"
                   + (f"THE PRESIDENT DECIDED: {t['choice']}" if t.get("choice") else ""))
    return "\n\n".join(out)


async def _run(system: str, prompt: str, tier: Tier, shape) -> AsyncIterator[dict]:
    provider = get_provider()
    yield {"type": "session", "provider": engine_name(provider)}
    for attempt in range(2):
        raw = ""
        try:
            async for delta in provider.stream(system, prompt, tier=tier):
                raw += delta
                yield {"type": "progress", "chars": len(raw)}
        except LLMError as exc:
            yield {"type": "error", "error": str(exc)}
            return
        try:
            yield {"type": "result", "data": shape(parse_reply(raw))}
            return
        except (ValueError, json.JSONDecodeError, TypeError, AttributeError):
            if attempt:
                yield {"type": "error", "error": "The World lost the thread (unreadable reply). Try that move again."}
                return
            yield {"type": "retry"}


async def start(scenario: str, custom: str, turns: int, today: str) -> AsyncIterator[dict]:
    snap = await briefing.snapshot()
    live = briefing.full(snap)[:6000]
    if scenario == "news":
        setup = ("Build the scenario from TODAY'S LIVE DATA below: pick the single most consequential live "
                 "story (a real storm, quake, conflict headline, market move or cyber threat) and escalate it "
                 "into a plausible crisis that lands on the President's desk this morning.")
    elif scenario == "custom" and custom.strip():
        setup = f"The scenario, as the President wrote it: {custom.strip()}"
    else:
        s = SCENARIOS.get(scenario) or SCENARIOS["taiwan"]
        setup = f"The scenario: {s['title']}. {s['brief']}"
    prompt = (f"{setup}\n\nThe game will last {turns} turns. This is TURN 1 of {turns}: set the scene, set the "
              f"starting indicators, and give the council's first three options.\n\n"
              f"TODAY'S LIVE DATA (ground the world in it)\n{live}")
    async for e in _run(_system(today), prompt, "deep", normalize_turn):
        yield e


async def turn(scenario_title: str, history: list[dict], choice: str, turns: int, today: str) -> AsyncIterator[dict]:
    n = len(history) + 1
    last = n >= turns
    prev = history[-1] if history else None
    prompt = (f"THE CRISIS: {scenario_title}\n\nTHE GAME SO FAR\n{_history_text(history)}\n\n"
              f"THE PRESIDENT'S DECISION NOW: {choice}\n\n"
              f"This is TURN {n} of {turns}. Advance the clock (hours to a day), resolve the decision's "
              f"consequences in 'consequence', move the adversaries, and update every indicator from where "
              f"it stood. "
              + ("This is the FINAL turn: bring the crisis to a resolution, good or bad (status 'resolved' "
                 "or 'catastrophe'), and still give three options for the aftermath."
                 if last else "Give three fresh options for what comes next. Keep status 'ongoing' unless the "
                              "crisis has truly ended."))
    async for e in _run(_system(today), prompt, "standard", lambda d: normalize_turn(d, prev)):
        yield e


async def report(scenario_title: str, history: list[dict], today: str) -> AsyncIterator[dict]:
    prompt = f"THE CRISIS: {scenario_title}\n\nTHE FULL GAME\n{_history_text(history)}"
    async for e in _run(_report_system(today), prompt, "deep", normalize_report):
        yield e
