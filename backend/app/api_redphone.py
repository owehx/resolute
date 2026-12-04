"""The Red Phone — routes under /api/redphone.

  GET  /api/redphone/setup              counterparts (fictional), topics from today's headlines
  POST /api/redphone/prepare            write the hidden dossier + the State call sheet; returns the sheet only
  POST /api/redphone/{id}/session       mint a Realtime key that plays the counterpart (dossier stays server-side)
  POST /api/redphone/{id}/whisper       one line of staff coaching from the call so far
  POST /api/redphone/{id}/end           score the call against the dossier; reveal the dossier
  GET  /api/redphone/calls              recent graded calls
"""

from __future__ import annotations

import os
from typing import Literal

import httpx
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from .agents import council, redphone
from .config import settings
from .llm import LLMError

router = APIRouter(prefix="/api/redphone")

MODEL = os.environ.get("OPENAI_REALTIME_MODEL", "gpt-realtime-2.1")


@router.get("/setup")
async def setup() -> dict:
    return await redphone.setup()


@router.get("/calls")
async def calls() -> dict:
    return {"calls": redphone.recent()}


class Prepare(BaseModel):
    country: str
    topic: str = Field(default="", max_length=300)
    difficulty: Literal["open", "tough", "hostile"] = "tough"


@router.post("/prepare")
async def prepare(req: Prepare) -> dict:
    if req.country not in redphone.COUNTERPARTS:
        raise HTTPException(404, "unknown counterpart")
    topic = req.topic.strip() or redphone.COUNTERPARTS[req.country]["default_topic"]
    try:
        return await redphone.prepare(req.country, topic, req.difficulty, council._today())
    except (LLMError, ValueError, TimeoutError) as exc:
        raise HTTPException(502, f"Could not prepare the call: {str(exc)[:200] or 'timed out'}") from exc


class SessionReq(BaseModel):
    interpreter: bool = False


@router.post("/{call_id}/session")
async def session(call_id: str, req: SessionReq | None = None) -> dict:
    key = os.environ.get("OPENAI_API_KEY")
    if not key:
        raise HTTPException(503, "Voice is not configured: set OPENAI_API_KEY in backend/.env")
    call = redphone.get_call(call_id)
    if not call:
        raise HTTPException(404, "unknown call")
    body = redphone.realtime_session_body(call, bool(req and req.interpreter), council._today(), MODEL)
    try:
        async with httpx.AsyncClient(timeout=20) as client:
            resp = await client.post("https://api.openai.com/v1/realtime/client_secrets", json=body,
                                     headers={"Authorization": f"Bearer {key}", "User-Agent": settings.user_agent})
    except httpx.HTTPError as exc:
        raise HTTPException(502, f"OpenAI unreachable: {exc}") from exc
    if resp.status_code != 200:
        try:
            msg = resp.json().get("error", {}).get("message") or resp.text[:300]
        except ValueError:
            msg = resp.text[:300]
        raise HTTPException(502, f"OpenAI refused the session: {msg}")
    data = resp.json()
    return {"value": data["value"], "expires_at": data.get("expires_at"), "model": MODEL,
            "voice": body["session"]["audio"]["output"]["voice"], "counterpart": redphone.public(call["country"])}


class Line(BaseModel):
    who: Literal["you", "them"]
    text: str = Field(max_length=4000)


class Transcript(BaseModel):
    transcript: list[Line] = Field(default_factory=list, max_length=400)
    seconds: float = 0


@router.post("/{call_id}/whisper")
async def whisper(call_id: str, req: Transcript) -> dict:
    call = redphone.get_call(call_id)
    if not call:
        raise HTTPException(404, "unknown call")
    try:
        return await redphone.whisper(call, [t.model_dump() for t in req.transcript], council._today())
    except (LLMError, ValueError, TimeoutError) as exc:
        raise HTTPException(502, f"No whisper: {str(exc)[:120] or 'timed out'}") from exc


@router.post("/{call_id}/end")
async def end(call_id: str, req: Transcript) -> dict:
    try:
        return await redphone.debrief(call_id, [t.model_dump() for t in req.transcript], req.seconds,
                                      council._today())
    except LookupError as exc:
        raise HTTPException(404, "unknown call") from exc
    except LLMError as exc:
        raise HTTPException(502, str(exc)[:300]) from exc
