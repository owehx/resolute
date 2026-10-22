"""Orchestration. A council session runs in four moves and streams every token:

  1. route       a fast model picks the advisors whose portfolios matter
  2. deliberate  those advisors write in parallel, each over its own live briefing
  3. debate      each advisor reads the others' bottom lines and answers one colleague
  4. decide      the Chief of Staff reads the positions and the exchange, and writes the memo

Events are plain dicts; the API layer turns them into server-sent events.
"""

from __future__ import annotations

import asyncio
import json
import re
import time
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable
from datetime import datetime
from zoneinfo import ZoneInfo

from ..config import settings
from ..llm import LLMError, engine_name, get_provider
from . import briefing
from .roster import (ADVISORS, BY_ID, CHIEF_OF_STAFF, advisor_system, chief_system, pdb_system,
                     router_system)

_STANCE = re.compile(r"STANCE:\s*\**\s*(SUPPORT|OPPOSE|CONDITIONAL)\s*\**\s*\|\s*CONFIDENCE:\s*\**\s*(\d{1,3})", re.I)
_BOTTOM = re.compile(r"\*\*Bottom line:\*\*\s*(.+)", re.I)
_TO = re.compile(r"^\s*TO:\s*([a-z]+)\s*$", re.I | re.M)


def _today() -> str:
    return datetime.now(ZoneInfo("America/New_York")).strftime("%A, %B %-d, %Y")


def parse_stance(text: str) -> tuple[str | None, int | None, str]:
    m = _STANCE.search(text)
    if not m:
        return None, None, text.strip()
    body = (text[: m.start()] + text[m.end():]).strip()
    return m.group(1).upper(), min(int(m.group(2)), 100), body


def bottom_line(text: str) -> str:
    m = _BOTTOM.search(text)
    return (m.group(1) if m else text.strip().split("\n")[0])[:300]


async def route(question: str) -> tuple[list[str], str]:
    provider = get_provider()
    try:
        raw = await asyncio.wait_for(provider.complete(router_system(), question, fast=True), 60)
        data = json.loads(raw[raw.index("{"): raw.rindex("}") + 1])
        ids = [i for i in data.get("advisors", []) if i in BY_ID]
        if len(ids) >= 3:
            return list(dict.fromkeys(ids))[:8], data.get("framing") or question
    except (LLMError, ValueError, asyncio.TimeoutError, json.JSONDecodeError):
        pass
    return ["nsa", "state", "treasury", "dhs", "counsel", "comms"], question


def debate_system(aid: str, today: str) -> str:
    a = BY_ID[aid]
    return f"""You are the {a.name} ({a.office}) in a council session with the President. Today is {today}.
You have read your colleagues' bottom lines. Pick the ONE colleague whose position most needs
answering from your portfolio — to push back, or to sharpen it — and speak to them directly.

First line exactly: TO: <their id>
Then 45–80 words, first person, addressed to them by title. Concrete, civil, pointed. No headings."""


async def _fan_out(ids: list[str], run: Callable[[str, asyncio.Queue], Awaitable[None]]) -> AsyncIterator[dict]:
    """Run one coroutine per advisor (bounded), and yield their events as they arrive."""
    queue: asyncio.Queue[dict | None] = asyncio.Queue()
    gate = asyncio.Semaphore(settings.max_parallel)

    async def guarded(aid: str) -> None:
        async with gate:
            await run(aid, queue)

    tasks = [asyncio.create_task(guarded(aid)) for aid in ids]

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


async def convene(question: str, advisor_ids: list[str] | None = None, debate: bool = True) -> AsyncIterator[dict]:
    provider = get_provider()
    session = uuid.uuid4().hex[:10]
    started = time.monotonic()
    yield {"type": "session", "id": session, "provider": engine_name(provider), "model": provider.model,
           "question": question}

    snap_task = asyncio.create_task(briefing.snapshot())

    if advisor_ids:
        ids, framing = [i for i in dict.fromkeys(advisor_ids) if i in BY_ID], question
    else:
        yield {"type": "phase", "phase": "routing"}
        ids, framing = await route(question)
    yield {"type": "routing", "advisors": ids, "framing": framing}

    snap = await snap_task
    today = _today()
    results: dict[str, dict] = {}

    # ── 2. Positions ──────────────────────────────────────────────────────────
    async def position(aid: str, queue: asyncio.Queue) -> None:
        adv = BY_ID[aid]
        prompt = (f"The President asks the council:\n\n\"{question}\"\n\n"
                  f"Decision framing: {framing}\n\n"
                  f"LIVE BRIEFING FOR YOUR PORTFOLIO\n{briefing.for_advisor(adv, snap)}")
        text = ""
        await queue.put({"type": "advisor_start", "id": aid})
        try:
            async for delta in provider.stream(advisor_system(adv, today), prompt):
                text += delta
                await queue.put({"type": "advisor_delta", "id": aid, "text": delta})
        except LLMError as exc:
            await queue.put({"type": "advisor_error", "id": aid, "error": str(exc)})
            return
        stance, confidence, body = parse_stance(text)
        results[aid] = {"stance": stance, "confidence": confidence, "text": body}
        await queue.put({"type": "advisor_done", "id": aid, "stance": stance, "confidence": confidence})

    yield {"type": "phase", "phase": "deliberating"}
    async for event in _fan_out(ids, position):
        yield event

    if not results:
        yield {"type": "error", "error": "No advisor could be reached. Check that a model is signed in."}
        yield {"type": "done", "seconds": round(time.monotonic() - started, 1), "tally": {}}
        return

    # ── 3. Debate ─────────────────────────────────────────────────────────────
    exchanges: list[dict] = []
    if debate and len(results) >= 2:
        table = "\n".join(f"- {aid} · {BY_ID[aid].name}: {bottom_line(r['text'])} "
                          f"[{r['stance'] or 'no stance'}]" for aid, r in results.items())

        async def rebut(aid: str, queue: asyncio.Queue) -> None:
            prompt = (f"The President's question: \"{question}\"\n\nYOUR POSITION\n{results[aid]['text']}\n\n"
                      f"COLLEAGUES' BOTTOM LINES (id · title: position)\n{table}\n\n"
                      f"You may not address yourself ({aid}).")
            text = ""
            await queue.put({"type": "debate_start", "id": aid})
            try:
                async for delta in provider.stream(debate_system(aid, today), prompt):
                    text += delta
                    await queue.put({"type": "debate_delta", "id": aid, "text": delta})
            except LLMError as exc:
                await queue.put({"type": "debate_error", "id": aid, "error": str(exc)})
                return
            m = _TO.search(text)
            to = m.group(1).lower() if m and m.group(1).lower() in results and m.group(1).lower() != aid else None
            body = _TO.sub("", text, count=1).strip()
            exchanges.append({"from": aid, "to": to, "text": body})
            await queue.put({"type": "debate_done", "id": aid, "to": to})

        yield {"type": "phase", "phase": "debating"}
        async for event in _fan_out(list(results), rebut):
            yield event

    # ── 4. Decision memo ──────────────────────────────────────────────────────
    yield {"type": "phase", "phase": "deciding"}
    yield {"type": "memo_start"}
    notes = "\n\n".join(
        f"### {BY_ID[aid].name} — {r['stance'] or 'NO STANCE'} ({r['confidence'] or '?'}%)\n{r['text']}"
        for aid, r in results.items())
    if exchanges:
        notes += "\n\nTHE EXCHANGE\n" + "\n".join(
            f"- {BY_ID[e['from']].name} → {BY_ID[e['to']].name if e['to'] else 'the room'}: {e['text']}"
            for e in exchanges)
    memo_prompt = f"The President's question: \"{question}\"\nFraming: {framing}\n\nCOUNCIL INPUT\n{notes}"
    try:
        async for delta in provider.stream(chief_system(today), memo_prompt):
            yield {"type": "memo_delta", "text": delta}
    except LLMError as exc:
        yield {"type": "error", "error": str(exc)}

    tally = {"SUPPORT": 0, "OPPOSE": 0, "CONDITIONAL": 0}
    for r in results.values():
        if r["stance"] in tally:
            tally[r["stance"]] += 1
    yield {"type": "done", "seconds": round(time.monotonic() - started, 1), "tally": tally,
           "provider": engine_name(provider), "chief": CHIEF_OF_STAFF.public()}


async def advisor_chat(aid: str, messages: list[dict]) -> AsyncIterator[dict]:
    """A private conversation with one advisor, grounded in its live briefing."""
    provider = get_provider()
    adv = BY_ID[aid]
    snap = await briefing.snapshot()
    system = (f"You are the {adv.name} ({adv.office}), speaking privately with the President of the "
              f"United States. Today is {_today()}.\nMandate: {adv.mandate}\nHow you argue: {adv.lens}\n\n"
              f"Answer as this official would in the Oval Office: direct, specific, in first person, "
              f"usually 60–160 words, markdown allowed. Ground claims in the live briefing when relevant "
              f"and never invent facts, quotes or figures.\n\nLIVE BRIEFING\n{briefing.for_advisor(adv, snap)}")
    transcript = "\n\n".join(
        f"{'PRESIDENT' if m['role'] == 'user' else adv.name.upper()}: {m['content']}" for m in messages[-12:])
    yield {"type": "session", "provider": engine_name(provider), "model": provider.model}
    try:
        async for delta in provider.stream(system, transcript + f"\n\n{adv.name.upper()}:"):
            yield {"type": "delta", "text": delta}
    except LLMError as exc:
        yield {"type": "error", "error": str(exc)}
    yield {"type": "done"}


async def daily_brief() -> AsyncIterator[dict]:
    provider = get_provider()
    yield {"type": "session", "provider": engine_name(provider), "model": provider.model}
    snap = await briefing.snapshot()
    prompt = f"LIVE DATA\n{briefing.full(snap)}"
    try:
        async for delta in provider.stream(pdb_system(_today()), prompt):
            yield {"type": "delta", "text": delta}
    except LLMError as exc:
        yield {"type": "error", "error": str(exc)}
    yield {"type": "done"}


__all__ = ["ADVISORS", "advisor_chat", "convene", "daily_brief", "parse_stance", "route"]
