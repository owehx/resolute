"""Resolute API.

  GET  /api/health              provider + model in use
  GET  /api/advisors            the council roster
  GET  /api/situation           every live feed, shaped for the Situation Room
  GET  /api/news/{desk}         headlines for one desk
  GET  /api/state/{abbr}        everything the feeds know about one state
  POST /api/council             convene the council            (server-sent events)
  POST /api/advisors/{id}/chat  a private conversation with one advisor (server-sent events)
  POST /api/brief               write the President's Daily Brief (server-sent events)
"""

from __future__ import annotations

import asyncio
import json
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Literal

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .agents import council, offices
from .agents.roster import ADVISORS, BY_ID, CHIEF_OF_STAFF
from .config import settings
from .data import sources
from .data.states import STATES
from .llm import engine_name, get_provider

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(message)s")


@asynccontextmanager
async def lifespan(_: FastAPI):
    # Warm the caches so the first page load is instant.
    asyncio.create_task(situation())
    yield
    await sources.client().aclose()


app = FastAPI(title="Resolute", version="0.1.0", lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])


def sse(events: AsyncIterator[dict]) -> StreamingResponse:
    async def body() -> AsyncIterator[bytes]:
        async for event in events:
            yield f"data: {json.dumps(event)}\n\n".encode()

    return StreamingResponse(body(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@app.get("/api/health")
async def health() -> dict:
    p = get_provider()
    return {"ok": True, "provider": engine_name(p), "model": p.model}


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


@app.post("/api/council")
async def convene(req: CouncilRequest) -> StreamingResponse:
    return sse(council.convene(req.question.strip(), req.advisors, req.debate))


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


@app.post("/api/brief")
async def brief() -> StreamingResponse:
    return sse(council.daily_brief())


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
