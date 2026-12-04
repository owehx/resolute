"""The roundtable: the council in live conversation.

Not parallel position papers — a discussion. One official speaks at a time, reacting to
whoever spoke last, and hands the floor to a colleague by name (or back to the
President). The President can cut in at any moment; whoever they address answers.
When the President calls it, the Chief of Staff closes with a decision memo that goes
into the record like any council session.

Stateless on the server: the browser sends the transcript with each turn, so turns
can be prefetched while the previous line is still being spoken.
"""

from __future__ import annotations

import re
import time
import uuid
from collections.abc import AsyncIterator

from .. import store
from ..llm import LLMError, engine_name, get_provider
from . import briefing
from .council import _today, memo_confidence, memo_options, route
from .roster import ADVISORS, BY_ID, CHIEF_OF_STAFF, chief_system

_NEXT = re.compile(r"^\s*NEXT:\s*([a-z]+)\s*$", re.IGNORECASE | re.MULTILINE)
_SHORT = {a.id: re.sub(r"^(Director, |Secretary of (the )?|Director of )", "", a.name) for a in ADVISORS}


def _aliases(aid: str) -> list[str]:
    a = BY_ID[aid]
    words = {a.person.split()[-1].lower(), aid, a.short.lower()}
    words |= {w.lower() for w in re.findall(r"[A-Za-z]{4,}", _SHORT[aid])
              if w.lower() not in {"national", "office", "director", "policy", "department", "council"}}
    return sorted(words)


def addressed(text: str, seated: list[str]) -> str | None:
    """Which seated official a line of the President's is aimed at, if any."""
    low = text.lower()
    best, at = None, 10**9
    for aid in seated:
        for w in _aliases(aid):
            m = re.search(rf"\b{re.escape(w)}\b", low)
            if m and m.start() < at:
                best, at = aid, m.start()
    return best


def _transcript(lines: list[dict], limit: int = 18) -> str:
    out = []
    for ln in lines[-limit:]:
        who = ln.get("speaker")
        name = ("THE PRESIDENT" if who == "president" else
                "CHIEF OF STAFF" if who == "cos" else
                f"{BY_ID[who].person.upper()} ({_SHORT[who]})" if who in BY_ID else str(who).upper())
        out.append(f"{name}: {ln.get('text', '').strip()}")
    return "\n".join(out)


def _system(aid: str, seated: list[str], today: str) -> str:
    a = BY_ID[aid]
    table = "\n".join(f"- {s}: {BY_ID[s].person}, {BY_ID[s].name}" for s in seated if s != aid)
    return f"""You are {a.person}, the {a.name} ({a.office}), in a live roundtable in the Situation Room with
the President of the United States and colleagues. Today is {today}.
Your mandate: {a.mandate}
How you argue: {a.lens}

This is a spoken conversation, not a memo. Speak in first person, naturally, like a real cabinet
official across the table: 1–3 sentences, at most 60 words. React directly to what was just said —
agree, push back, add the fact that changes the picture, or answer the question put to you. Argue
from YOUR portfolio; disagree when your portfolio says so. Use the live briefing for any figure and
never invent numbers, quotes or events. No headings, no lists, no markdown, no stage directions.
Don't open with an honorific (no "Mr. President", no "Madam President"); just speak, as people do
mid-conversation. Use colleagues' surnames or titles.
You may address a colleague by title or surname to draw them in.

Colleagues at the table (id: name, title):
{table}

After your line, on its own final line, write exactly one of:
NEXT: <colleague id>   — the colleague who should answer you (prefer one you addressed or challenged)
NEXT: president        — only if you asked the President a direct question or need a decision"""


async def turn(question: str, seated: list[str], lines: list[dict], speaker: str | None) -> AsyncIterator[dict]:
    """One official's line. `speaker` None → pick: whoever the last line handed to, or was addressed."""
    seated = [s for s in dict.fromkeys(seated) if s in BY_ID]
    if not seated:
        yield {"type": "error", "error": "No one is seated."}
        return
    last = lines[-1] if lines else None
    if speaker not in seated:
        speaker = None
        if last and last.get("speaker") == "president":
            speaker = addressed(last.get("text", ""), seated)
        if not speaker and last and last.get("next") in seated:
            speaker = last["next"]
        if not speaker:  # whoever has spoken least, never the last speaker
            counts = {s: sum(1 for ln in lines if ln.get("speaker") == s) for s in seated}
            pool = [s for s in seated if not last or s != last.get("speaker")] or seated
            speaker = min(pool, key=lambda s: (counts[s], seated.index(s)))
    provider = get_provider()
    snap = await briefing.snapshot()
    prompt = (f"THE QUESTION BEFORE THE ROOM: \"{question}\"\n\n"
              f"YOUR LIVE BRIEFING\n{briefing.for_advisor(BY_ID[speaker], snap)[:4000]}\n\n"
              f"THE CONVERSATION SO FAR\n{_transcript(lines) or '(you open the discussion)'}\n\n"
              f"{BY_ID[speaker].person.upper()}:")
    yield {"type": "turn_start", "speaker": speaker, "provider": engine_name(provider)}
    text = ""
    try:
        async for delta in provider.stream(_system(speaker, seated, _today()), prompt):
            text += delta
            # Hold back a trailing "NEXT:" line from the live text.
            cut = text.rfind("\nNEXT")
            shown = text if cut < 0 else text[:cut]
            yield {"type": "delta", "speaker": speaker, "text": shown}
    except LLMError as exc:
        yield {"type": "error", "error": str(exc)}
        return
    m = _NEXT.search(text)
    nxt = m.group(1).lower() if m else None
    if nxt not in seated and nxt != "president":
        nxt = None
    if nxt == speaker:
        nxt = None
    body = _NEXT.sub("", text).strip().strip('"')
    yield {"type": "turn_done", "speaker": speaker, "text": body, "next": nxt}


def opening(question: str, framing: str, seated: list[str]) -> dict:
    first = seated[0]
    a = BY_ID[first]
    line = (f"{framing.rstrip('.')}. Around the table today: "
            f"{', '.join(BY_ID[s].person.split()[-1] for s in seated[:-1])} and {BY_ID[seated[-1]].person.split()[-1]}. "
            f"{a.person.split()[-1]}, start us off.") if len(seated) > 1 else f"{framing} {a.person}, start us off."
    return {"speaker": "cos", "text": line, "next": first}


async def start(question: str, advisors: list[str] | None) -> dict:
    if advisors:
        seated = [a for a in dict.fromkeys(advisors) if a in BY_ID][:7]
        framing = question
    else:
        seated, framing = await route(question)
        seated = seated[:6]
    return {"id": uuid.uuid4().hex[:10], "question": question, "framing": framing, "seated": seated,
            "opening": opening(question, framing, seated), "chief": CHIEF_OF_STAFF.public()}


async def close(rid: str, question: str, seated: list[str], lines: list[dict]) -> AsyncIterator[dict]:
    """The Chief of Staff's memo from the conversation; saved to the record."""
    provider = get_provider()
    started = time.monotonic()
    notes = _transcript(lines, limit=80)
    prompt = (f"The President's question: \"{question}\"\n\nThis came out of a live roundtable, not written "
              f"positions. THE CONVERSATION\n{notes}")
    memo = ""
    yield {"type": "memo_start"}
    try:
        async for delta in provider.stream(chief_system(_today()), prompt, tier="deep"):
            memo += delta
            yield {"type": "memo_delta", "text": delta}
    except LLMError as exc:
        yield {"type": "error", "error": str(exc)}
        return
    spoke = {s: " ".join(ln["text"] for ln in lines if ln.get("speaker") == s) for s in seated}
    exchanges = [{"from": ln["speaker"], "to": ln.get("next") if ln.get("next") in BY_ID else None,
                  "text": ln["text"]} for ln in lines if ln.get("speaker") in BY_ID]
    options, confidence = memo_options(memo), memo_confidence(memo)
    store.save_session({
        "id": rid, "created_at": time.time(), "parent_id": None, "question": question,
        "framing": "Roundtable", "advisors": seated,
        "positions": {s: {"stance": None, "confidence": None, "text": t} for s, t in spoke.items() if t},
        "exchanges": exchanges, "memo": memo, "options": options,
        "tally": {"SUPPORT": 0, "OPPOSE": 0, "CONDITIONAL": 0}, "confidence": confidence,
        "seconds": round(time.monotonic() - started, 1), "engine": engine_name(provider),
    })
    yield {"type": "done", "id": rid, "options": options, "confidence": confidence}
