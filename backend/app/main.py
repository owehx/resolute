"""Resolute API.

  GET    /api/health                   the reasoning engine: provider, models, auth, status
  POST   /api/engine/test              one tiny call to prove the engine answers
  GET    /api/advisors                 the council roster
  GET    /api/situation                every live feed, shaped for the Situation Room
  GET    /api/world                    the Earth view: global quakes, NASA EONET, storms, ISS, news
  GET    /api/world/iss                the space station now, and its ground track
  GET    /api/markets                  Polymarket: the board a President should watch
  GET    /api/markets/midterms         the 2026 midterms, scored against the markets
  GET    /api/markets/history          price history for one outcome
  GET    /api/news/{desk}              headlines for one desk
  GET    /api/state/{abbr}             everything the feeds know about one state
  POST   /api/council                  convene the council, or follow one up   (SSE)
  GET    /api/sessions                 the decision log
  GET    /api/sessions/{id}            one session in full, with the thread it belongs to
  POST   /api/sessions/{id}/decision   record the President's decision
  DELETE /api/sessions/{id}/decision   take it back
  DELETE /api/sessions/{id}             strike a session from the log
  POST   /api/advisors/{id}/chat       a private conversation with one advisor (SSE)
  GET    /api/offices/{id}             an office and its desk of tools
  POST   /api/offices/{id}/run         run one tool                            (SSE)
  GET    /api/offices/{id}/documents   documents the office has produced
  DELETE /api/documents/{id}           discard one
  POST   /api/post-check               five offices review a draft post        (SSE)
  GET    /api/brief/today              today's Daily Brief, if written
  POST   /api/brief                    today's Daily Brief (kept; fresh=true rewrites) (SSE)
"""

from __future__ import annotations

import asyncio
import json
import logging
import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Literal

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import store
from .agents import council, offices
from .agents.roster import ADVISORS, BY_ID, CHIEF_OF_STAFF
from .config import settings
from .data import markets, sources, world
from .data.states import STATES
from .llm import LLMError, engine_name, get_provider

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(message)s")


@asynccontextmanager
async def lifespan(_: FastAPI):
    # Warm the caches so the first page load is instant, and prove the engine answers
    # (one tiny call) so the sidebar turns green before anyone asks the council anything.
    asyncio.create_task(situation())
    asyncio.create_task(_warm_engine())
    for warm in (markets.opinion(), markets.board(), markets.midterms(), markets.field_2028(), markets.all_offices(),
                 world.world_quakes(), world.eonet(), world.iss_track()):
        asyncio.create_task(warm)
    yield
    await sources.client().aclose()


async def _warm_engine() -> None:
    try:
        await asyncio.wait_for(
            get_provider().complete("Reply with exactly: READY", "Status?", tier="fast"), 90)
    except (LLMError, TimeoutError) as exc:  # the sidebar shows the error; the app still serves
        logging.getLogger("resolute").warning("engine self-test failed: %s", exc)


app = FastAPI(title="Resolute", version="0.2.0", lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])
# Compress JSON (city models, market histories); streams (text/event-stream) are left alone.
app.add_middleware(GZipMiddleware, minimum_size=2048)


def sse(events: AsyncIterator[dict]) -> StreamingResponse:
    async def body() -> AsyncIterator[bytes]:
        async for event in events:
            yield f"data: {json.dumps(event)}\n\n".encode()

    return StreamingResponse(body(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@app.get("/api/health")
async def health() -> dict:
    p = get_provider()
    return {"ok": True, "provider": engine_name(p), "model": p.model, "engine": p.describe(),
            "record": store.counts()}


@app.post("/api/engine/test")
async def engine_test() -> dict:
    p = get_provider()
    if hasattr(p, "unbench"):
        p.unbench()  # the President asked to try again: give Claude another chance
    started = time.monotonic()
    try:
        reply = await asyncio.wait_for(
            p.complete("You are a system check. Reply with exactly the word READY.", "Status?", tier="fast"), 90)
        return {"ok": "READY" in reply.upper(), "reply": reply.strip()[:80], "provider": engine_name(p),
                "seconds": round(time.monotonic() - started, 1), "engine": p.describe()}
    except (TimeoutError, LLMError) as exc:
        return {"ok": False, "error": str(exc)[:400] or "timed out", "provider": engine_name(p),
                "seconds": round(time.monotonic() - started, 1), "engine": p.describe()}


@app.get("/api/advisors")
async def advisors() -> dict:
    return {"advisors": [a.public() for a in ADVISORS], "chief": CHIEF_OF_STAFF.public()}


@app.get("/api/situation")
async def situation() -> dict:
    (nws, fema, quakes, debt, labor, eos, news, storms, fires, cyber, swpc, yields,
     bills) = await asyncio.gather(
        sources.weather_alerts(), sources.fema_declarations(), sources.earthquakes(),
        sources.national_debt(), sources.labor(), sources.executive_orders(), sources.all_news(8),
        sources.storms(), sources.wildfires(), sources.cyber(), sources.space_weather(),
        sources.yields(), sources.congress(),
    )
    deficit = await sources.deficit()
    return {
        "storms": storms,
        "fires": fires,
        "cyber": cyber,
        "space_weather": swpc,
        "yields": yields,
        "congress": bills,
        "deficit": deficit,
        "weather": {k: nws[k] for k in ("total", "severe", "by_state", "worst_by_state", "events")}
        | {"alerts": nws["alerts"][:60]},
        "fema": fema,
        "quakes": quakes,
        "debt": debt,
        "labor": labor,
        "executive_orders": eos,
        "news": news,
        "desks": {k: v[0] for k, v in sources.DESKS.items()},
    }


@app.get("/api/world")
async def world_view() -> dict:
    """Everything the Earth view draws: quakes, NASA events, storms, fires, the ISS, headlines."""
    quakes, events, storms, fires, station, track, headlines = await asyncio.gather(
        world.world_quakes(), world.eonet(), sources.storms(), sources.wildfires(), world.iss(),
        world.iss_track(), sources.all_news(8))
    return {"quakes": quakes, "events": events, "storms": storms,
            "fires": {**fires, "items": fires["items"][:60]},
            "iss": {"now": station, "track": track}, "news": headlines}


@app.get("/api/world/iss")
async def iss_now() -> dict:
    station, track = await asyncio.gather(world.iss(), world.iss_track())
    return {"now": station, "track": track}


@app.get("/api/markets")
async def markets_board() -> dict:
    """A curated board of Polymarket markets a President should watch."""
    return await markets.board()


@app.get("/api/markets/midterms")
async def markets_midterms() -> dict:
    """The 2026 midterms, scored: the markets on election morning against the results."""
    data = await markets.midterms()
    if not data:
        raise HTTPException(503, "Polymarket is not answering right now")
    return data


@app.get("/api/markets/2028")
async def markets_2028() -> dict:
    """Every 2028 contender: odds of the nomination against odds of the presidency."""
    return await markets.field_2028()


@app.get("/api/markets/office/{aid}")
async def markets_office(aid: str) -> dict:
    if aid not in BY_ID:
        raise HTTPException(404, "unknown office")
    return {"office": aid, "events": await markets.for_office(aid)}


@app.get("/api/opinion")
async def public_opinion() -> dict:
    """Public opinion, live: the President's approval as priced on Polymarket and Kalshi."""
    return await markets.opinion()


@app.get("/api/opinion/history")
async def public_opinion_history() -> dict:
    """Approval over time: weekly settled RCP values on both exchanges, and this week's live implied line."""
    return await markets.opinion_history()


@app.get("/api/markets/search")
async def markets_search(q: str) -> dict:
    """Find live Polymarket markets on any topic (for the voice aide and the search box)."""
    return {"q": q, "events": await markets.search(q)}


@app.get("/api/markets/history")
async def markets_history(token: str, interval: Literal["1d", "1w", "1m", "3m", "max"] = "1m") -> dict:
    return {"token": token, "interval": interval, "history": await markets.history(token, interval)}


@app.get("/api/news/{desk}")
async def news(desk: str) -> dict:
    if desk not in sources.DESKS:
        raise HTTPException(404, "unknown desk")
    return {"desk": desk, "items": await sources.news(desk)}


@app.get("/api/state/{abbr}")
async def state(abbr: str) -> dict:
    abbr = abbr.upper()
    if abbr not in STATES:
        raise HTTPException(404, "unknown state")
    nws, fema, quakes = await asyncio.gather(
        sources.weather_alerts(), sources.fema_declarations(), sources.earthquakes())
    return {
        "abbr": abbr,
        "name": STATES[abbr][0],
        "alerts": [a for a in nws["alerts"] if abbr in a["states"]][:25],
        "alert_count": nws["by_state"].get(abbr, 0),
        "disasters": [d for d in fema["items"] if d["state"] == abbr][:12],
        "quakes": [q for q in quakes["items"] if q["state"] == abbr][:12],
    }


class CouncilRequest(BaseModel):
    question: str = Field(min_length=3, max_length=2000)
    advisors: list[str] | None = None
    debate: bool = True
    parent_id: str | None = None


@app.post("/api/council")
async def convene(req: CouncilRequest) -> StreamingResponse:
    return sse(council.convene(req.question.strip(), req.advisors, req.debate, req.parent_id))


@app.get("/api/sessions")
async def sessions() -> dict:
    return {"sessions": store.list_sessions()}


@app.get("/api/sessions/{sid}")
async def session(sid: str) -> dict:
    s = store.get_session(sid)
    if not s:
        raise HTTPException(404, "unknown session")
    chain = store.thread(sid)
    followups = [x["id"] for x in store.list_sessions() if x.get("parent_id") == sid]
    return {"session": s, "thread": [{"id": x["id"], "question": x["question"], "created_at": x["created_at"],
                                      "decision": x.get("decision")} for x in chain],
            "followups": followups}


class Decision(BaseModel):
    choice: str = Field(min_length=1, max_length=400)
    note: str = Field(default="", max_length=2000)


@app.post("/api/sessions/{sid}/decision")
async def decide(sid: str, d: Decision) -> dict:
    if not store.get_session(sid):
        raise HTTPException(404, "unknown session")
    return {"session": store.decide(sid, d.choice.strip(), d.note.strip())}


@app.delete("/api/sessions/{sid}/decision")
async def undecide(sid: str) -> dict:
    store.undecide(sid)
    return {"ok": True}


@app.delete("/api/sessions/{sid}")
async def strike(sid: str) -> dict:
    store.delete_session(sid)
    return {"ok": True}


class ChatMessage(BaseModel):
    role: Literal["user", "advisor"]
    content: str = Field(max_length=4000)


class ChatRequest(BaseModel):
    messages: list[ChatMessage] = Field(min_length=1, max_length=40)


@app.post("/api/advisors/{aid}/chat")
async def chat(aid: str, req: ChatRequest) -> StreamingResponse:
    if aid not in BY_ID:
        raise HTTPException(404, "unknown advisor")
    return sse(council.advisor_chat(aid, [m.model_dump() for m in req.messages]))


@app.get("/api/offices/{aid}")
async def get_office(aid: str) -> dict:
    if aid not in BY_ID:
        raise HTTPException(404, "unknown office")
    return offices.office(aid)


class ToolRequest(BaseModel):
    tool: str
    input: str = Field(default="", max_length=3000)


@app.get("/api/offices/{aid}/documents")
async def documents(aid: str) -> dict:
    if aid not in BY_ID:
        raise HTTPException(404, "unknown office")
    return {"documents": store.list_documents(aid)}


@app.delete("/api/documents/{did}")
async def discard(did: str) -> dict:
    store.delete_document(did)
    return {"ok": True}


@app.post("/api/offices/{aid}/run")
async def run_tool(aid: str, req: ToolRequest) -> StreamingResponse:
    if aid not in offices.OFFICE_TOOLS or req.tool not in {t.id for t in offices.OFFICE_TOOLS[aid]}:
        raise HTTPException(404, "unknown tool")
    return sse(offices.run_tool(aid, req.tool, req.input.strip(), council._today()))


class PostCheck(BaseModel):
    draft: str = Field(min_length=3, max_length=3000)


@app.post("/api/post-check")
async def post_check(req: PostCheck) -> StreamingResponse:
    return sse(offices.post_check(req.draft.strip(), council._today()))


@app.get("/api/brief/today")
async def brief_today() -> dict:
    """Today's brief if it has been written, without writing one."""
    return {"day": council._day_key(), "brief": store.get_brief(council._day_key())}


class BriefRequest(BaseModel):
    fresh: bool = False


@app.post("/api/brief")
async def brief(req: BriefRequest | None = None) -> StreamingResponse:
    return sse(council.daily_brief(fresh=bool(req and req.fresh)))


# ── Routers (before the SPA catch-all below, or it would swallow them) ───────
from .api_audio import router as audio_router
from .api_city import router as city_router
from .api_orders import router as orders_router
from .api_redphone import router as redphone_router
from .api_roundtable import router as roundtable_router
from .api_space import router as space_router
from .api_voice import router as voice_router
from .api_wargame import router as wargame_router

app.include_router(wargame_router)
app.include_router(voice_router)
app.include_router(city_router)
app.include_router(audio_router)
app.include_router(orders_router)
app.include_router(redphone_router)
app.include_router(roundtable_router)
app.include_router(space_router)


# ── The built frontend, served from the same origin ──────────────────────────
dist = settings.frontend_dist
if dist.exists():
    app.mount("/assets", StaticFiles(directory=dist / "assets"), name="assets")

    @app.get("/{path:path}", include_in_schema=False)
    async def spa(path: str) -> FileResponse:
        target = dist / path
        if path and target.is_file():
            return FileResponse(target)
        # index.html must never be cached, or a rebuild serves yesterday's bundle.
        return FileResponse(dist / "index.html", headers={"Cache-Control": "no-cache"})
