"""The war game's API. Included by main.py:

  GET  /api/wargame/scenarios   the preset crises
  POST /api/wargame/start       set the scene: turn 1                 (SSE)
  POST /api/wargame/turn        the President decides; the World moves (SSE)
  POST /api/wargame/report      the after-action report               (SSE)
"""

from __future__ import annotations

import json
from collections.abc import AsyncIterator
from typing import Any

from fastapi import APIRouter
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from .agents import council, wargame

router = APIRouter(prefix="/api/wargame", tags=["wargame"])


def _sse(events: AsyncIterator[dict]) -> StreamingResponse:
    async def body() -> AsyncIterator[bytes]:
        async for event in events:
            yield f"data: {json.dumps(event)}\n\n".encode()

    return StreamingResponse(body(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@router.get("/scenarios")
async def scenarios() -> dict:
    return {"scenarios": [{"id": k, **v} for k, v in wargame.SCENARIOS.items()]}


class StartRequest(BaseModel):
    scenario: str = Field(default="taiwan", max_length=40)
    custom: str = Field(default="", max_length=1500)
    turns: int = Field(default=5, ge=2, le=10)


@router.post("/start")
async def start(req: StartRequest) -> StreamingResponse:
    return _sse(wargame.start(req.scenario, req.custom, req.turns, council._today()))


class TurnRequest(BaseModel):
    title: str = Field(default="The crisis", max_length=200)
    history: list[dict[str, Any]] = Field(min_length=1, max_length=12)
    choice: str = Field(min_length=2, max_length=1500)
    turns: int = Field(default=5, ge=2, le=10)


@router.post("/turn")
async def turn(req: TurnRequest) -> StreamingResponse:
    return _sse(wargame.turn(req.title, req.history, req.choice.strip(), req.turns, council._today()))


class ReportRequest(BaseModel):
    title: str = Field(default="The crisis", max_length=200)
    history: list[dict[str, Any]] = Field(min_length=1, max_length=12)


@router.post("/report")
async def report(req: ReportRequest) -> StreamingResponse:
    return _sse(wargame.report(req.title, req.history, council._today()))
