"""Order Studio's API. Included by main.py:

  GET    /api/orders/examples     intent ideas drawn from the live feeds
  GET    /api/orders/precedents   precedent executive orders for an intent (Federal Register)
  POST   /api/orders/draft        precedents, then the drafted order             (SSE)
  POST   /api/orders/gauntlet     five offices review the draft in parallel      (SSE)
  POST   /api/orders/revise       redraft answering the gauntlet's fixes         (SSE)
  GET    /api/orders              the saved orders
  GET    /api/orders/{id}         one order, every version
  POST   /api/orders              save (create or update; signed_at signs it)
  DELETE /api/orders/{id}         discard
"""

from __future__ import annotations

import json
from collections.abc import AsyncIterator
from typing import Any

from fastapi import APIRouter, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from .agents import council, orders

router = APIRouter(prefix="/api/orders", tags=["orders"])


def _sse(events: AsyncIterator[dict]) -> StreamingResponse:
    async def body() -> AsyncIterator[bytes]:
        async for event in events:
            yield f"data: {json.dumps(event)}\n\n".encode()

    return StreamingResponse(body(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@router.get("/examples")
async def examples() -> dict:
    return {"examples": await orders.examples()}


@router.get("/precedents")
async def precedents(intent: str) -> dict:
    return await orders.precedents(intent[:600])


class DraftRequest(BaseModel):
    intent: str = Field(min_length=8, max_length=2000)


@router.post("/draft")
async def draft(req: DraftRequest) -> StreamingResponse:
    return _sse(orders.draft(req.intent.strip(), council._today()))


class GauntletRequest(BaseModel):
    text: str = Field(min_length=50, max_length=30000)
    intent: str = Field(default="", max_length=2000)


@router.post("/gauntlet")
async def gauntlet(req: GauntletRequest) -> StreamingResponse:
    return _sse(orders.gauntlet(req.text, req.intent, council._today()))


class ReviseRequest(BaseModel):
    text: str = Field(min_length=50, max_length=30000)
    intent: str = Field(default="", max_length=2000)
    findings: list[dict[str, Any]] = Field(default_factory=list, max_length=60)


@router.post("/revise")
async def revise(req: ReviseRequest) -> StreamingResponse:
    return _sse(orders.revise(req.text, req.intent, req.findings, council._today()))


@router.get("")
async def listing() -> dict:
    return {"orders": orders.listing()}


@router.get("/{oid}")
async def one(oid: str) -> dict:
    o = orders.get(oid)
    if not o:
        raise HTTPException(404, "unknown order")
    return {"order": o}


class SaveRequest(BaseModel):
    id: str | None = Field(default=None, max_length=20)
    title: str = Field(default="Untitled order", max_length=300)
    intent: str = Field(default="", max_length=3000)
    text: str = Field(min_length=1, max_length=30000)
    versions: list[str] = Field(default_factory=list, max_length=12)
    gauntlet: dict[str, Any] = Field(default_factory=dict)
    precedents: list[dict[str, Any]] = Field(default_factory=list, max_length=10)
    signed_at: float | None = None


@router.post("")
async def save(req: SaveRequest) -> dict:
    return {"order": orders.save(req.model_dump())}


@router.delete("/{oid}")
async def discard(oid: str) -> dict:
    orders.delete(oid)
    return {"ok": True}
