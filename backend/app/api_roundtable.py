"""The roundtable — the council in live conversation (see agents/roundtable.py).

  POST /api/roundtable/start   {question, advisors?}                → seats + the Chief of Staff's opening
  POST /api/roundtable/turn    {question, seated, lines, speaker?}  → one official's line        (SSE)
  POST /api/roundtable/close   {id, question, seated, lines}        → the memo, saved to the record (SSE)
"""

from __future__ import annotations

import json
from collections.abc import AsyncIterator

from fastapi import APIRouter
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from .agents import roundtable

router = APIRouter(prefix="/api/roundtable")


def _sse(events: AsyncIterator[dict]) -> StreamingResponse:
    async def body() -> AsyncIterator[bytes]:
        async for e in events:
            yield f"data: {json.dumps(e)}\n\n".encode()

    return StreamingResponse(body(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


class Line(BaseModel):
    speaker: str = Field(max_length=20)
    text: str = Field(max_length=2000)
    next: str | None = None


class Start(BaseModel):
    question: str = Field(min_length=3, max_length=1000)
    advisors: list[str] | None = None


class Turn(BaseModel):
    question: str = Field(max_length=1000)
    seated: list[str] = Field(min_length=1, max_length=8)
    lines: list[Line] = Field(default_factory=list, max_length=120)
    speaker: str | None = None


class Close(BaseModel):
    id: str = Field(max_length=20)
    question: str = Field(max_length=1000)
    seated: list[str] = Field(min_length=1, max_length=8)
    lines: list[Line] = Field(min_length=1, max_length=200)


@router.post("/start")
async def start(req: Start) -> dict:
    return await roundtable.start(req.question.strip(), req.advisors)


@router.post("/turn")
async def turn(req: Turn) -> StreamingResponse:
    return _sse(roundtable.turn(req.question, req.seated, [ln.model_dump() for ln in req.lines], req.speaker))


@router.post("/close")
async def close(req: Close) -> StreamingResponse:
    return _sse(roundtable.close(req.id, req.question, req.seated, [ln.model_dump() for ln in req.lines]))
