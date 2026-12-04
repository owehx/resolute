"""Audio: every official speaks in a voice of their own.

  GET  /api/audio/status          which voice engine is speaking (OpenAI, the Mac's voices, or none)
  POST /api/audio/prepare         register a line to speak → {id, url, provider, voice}; generates nothing yet
  GET  /api/audio/clip/{id}       the audio for a prepared line (generated once, then served from disk)
  POST /api/audio/speak           one-shot: text in, audio out

Voices, best first:
  1. OpenAI TTS (gpt-4o-mini-tts) — realistic, with per-official delivery instructions.
     Benched for 15 minutes when the key is missing, out of credits or rejected.
  2. The Mac's own voices (`say`, encoded to AAC with no extra install) — local, free, instant.
The browser falls back to its own speech synthesis if both are unavailable (503).

Every clip is cached on disk in var/audio/ by a hash of (engine, voice, delivery, text), so a
session replays instantly and a second listen costs nothing.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import os
import re
import shutil
import time
from pathlib import Path

import httpx
from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel, Field

from .agents.roster import ADVISORS, BY_ID
from .api_voice import ADVISOR_VOICES
from .config import ROOT, settings

router = APIRouter(prefix="/api/audio")
log = logging.getLogger("resolute.audio")

CACHE = ROOT / "var" / "audio"
MAX_CHARS = 1400
OPENAI_MODEL = os.environ.get("OPENAI_TTS_MODEL", "gpt-4o-mini-tts")
SAY = shutil.which("say")

# How each official sounds on the line (OpenAI `instructions`).
DELIVERY = {
    "nsa": "Measured, low and deliberate. A national security advisor in a secure room: calm gravity, short pauses.",
    "state": "Poised and diplomatic, warm but exact. Every word chosen.",
    "defense": "Firm, clipped, military cadence. Confident and economical.",
    "treasury": "Dry, assured, precise with numbers. A seasoned markets voice.",
    "nec": "Clear and practical, plain-spoken, talking about family budgets.",
    "dhs": "Urgent but steady. Operational, crisp, like an emergency briefing.",
    "dni": "Quiet, careful, hedged. Separates what is known from what is assessed.",
    "counsel": "Precise and careful, lawyerly, unhurried. Slight emphasis on qualifiers.",
    "energy": "Grounded and practical, engineer's directness.",
    "hhs": "Compassionate and clinical at once. Calm physician's voice.",
    "ostp": "Thoughtful and quick, a scientist explaining clearly.",
    "omb": "Brisk and numerical, budget-office realism.",
    "comms": "Brisk, punchy and media-savvy. Energetic, headline rhythm.",
    "cos": "Calm, decisive and authoritative. The Chief of Staff summing up for the President. Steady pace.",
    "aide": "Friendly, clear and composed.",
}

# The Chief of Staff is not on the advisor roster; give him a voice of his own.
OPENAI_VOICE = {**ADVISOR_VOICES, "cos": "onyx", "aide": "marin"}

# The Mac's voices: distinct, natural-sounding where possible, one per official.
LOCAL_VOICE = {
    "nsa": "Samantha", "state": "Moira", "defense": "Reed (English (US))", "treasury": "Daniel",
    "nec": "Flo (English (US))", "dhs": "Sandy (English (US))", "dni": "Rocko (English (US))",
    "counsel": "Karen", "energy": "Eddy (English (US))", "hhs": "Shelley (English (UK))",
    "ostp": "Reed (English (UK))", "omb": "Tessa", "comms": "Flo (English (UK))",
    "cos": "Daniel", "aide": "Samantha",
}
LOCAL_RATE = {"comms": 200, "dhs": 195, "omb": 195, "nsa": 175, "counsel": 172, "dni": 172, "cos": 178}

_bench_until = 0.0
_bench_reason: str | None = None
_local_voices: set[str] | None = None
_locks: dict[str, asyncio.Lock] = {}


def _openai_key() -> str | None:
    return os.environ.get("OPENAI_API_KEY") or None


def _openai_ready() -> bool:
    return bool(_openai_key()) and time.monotonic() >= _bench_until


def _bench(reason: str, minutes: float = 15) -> None:
    global _bench_until, _bench_reason
    _bench_until = time.monotonic() + minutes * 60
    _bench_reason = reason[:200]
    log.warning("OpenAI TTS benched for %.0f min: %s", minutes, reason[:200])


def _installed_local_voices() -> set[str]:
    global _local_voices
    if _local_voices is None:
        _local_voices = set()
        if SAY:
            try:
                import subprocess

                out = subprocess.run([SAY, "-v", "?"], check=False, capture_output=True,
                                     text=True, timeout=10).stdout
                _local_voices = {re.split(r"\s{2,}", line.strip())[0] for line in out.splitlines() if line.strip()}
            except (OSError, subprocess.SubprocessError):
                _local_voices = set()
    return _local_voices


def _local_voice(speaker: str) -> str | None:
    have = _installed_local_voices()
    for v in (LOCAL_VOICE.get(speaker), "Samantha", "Daniel", "Karen"):
        if v and v in have:
            return v
    return None


def clean(text: str) -> str:
    """Markdown → speakable text."""
    t = re.sub(r"^\|?\s*:?-{2,}.*$", "", text, flags=re.MULTILINE)
    t = re.sub(r"^\|(.+)\|$", lambda m: ". ".join(c.strip() for c in m.group(1).split("|") if c.strip()) + ".", t,
               flags=re.MULTILINE)
    t = re.sub(r"\[(.*?)\]\(.*?\)", r"\1", t)
    t = re.sub(r"^#+\s*", "", t, flags=re.MULTILINE)
    t = re.sub(r"^\s*[-*•]\s+", "", t, flags=re.MULTILINE)
    t = re.sub(r"[*_`>#]", "", t)
    t = re.sub(r"\s+", " ", t).strip()
    if len(t) > MAX_CHARS:
        cut = t[:MAX_CHARS]
        t = cut[: max(cut.rfind(". "), cut.rfind("? "), MAX_CHARS // 2) + 1]
    return t


class Line(BaseModel):
    text: str = Field(min_length=1, max_length=8000)
    advisor: str | None = None  # an advisor id, "cos" (Chief of Staff) or "aide"
    voice: str | None = None  # explicit OpenAI voice name (overrides the advisor's)
    style: str | None = Field(default=None, max_length=300)  # extra delivery note


def _spec(line: Line) -> dict:
    speaker = line.advisor if line.advisor in {*BY_ID, "cos", "aide"} else "aide"
    text = clean(line.text)
    if not text:
        raise HTTPException(400, "nothing to say")
    instructions = DELIVERY.get(speaker, DELIVERY["aide"]) + (f" {line.style}" if line.style else "")
    return {"text": text, "speaker": speaker, "voice": line.voice or OPENAI_VOICE.get(speaker, "alloy"),
            "instructions": instructions}


def _engine() -> str | None:
    if _openai_ready():
        return "openai"
    if SAY and _installed_local_voices():
        return "local"
    return None


def _clip_id(spec: dict, engine: str) -> str:
    voice = spec["voice"] if engine == "openai" else (_local_voice(spec["speaker"]) or "")
    raw = json.dumps([engine, OPENAI_MODEL if engine == "openai" else "say", voice, spec["instructions"],
                      spec["text"]])
    return hashlib.sha1(raw.encode()).hexdigest()[:24]


def _paths(cid: str) -> tuple[Path, Path, Path]:
    return CACHE / f"{cid}.json", CACHE / f"{cid}.mp3", CACHE / f"{cid}.m4a"


def _register(spec: dict) -> dict:
    engine = _engine()
    if not engine:
        raise HTTPException(503, "No voice engine: add OpenAI credits or run on a Mac")
    cid = _clip_id(spec, engine)
    CACHE.mkdir(parents=True, exist_ok=True)
    meta, *_ = _paths(cid)
    if not meta.exists():
        meta.write_text(json.dumps({**spec, "engine": engine}))
    return {"id": cid, "url": f"/api/audio/clip/{cid}", "provider": engine, "speaker": spec["speaker"],
            "voice": spec["voice"] if engine == "openai" else _local_voice(spec["speaker"]),
            "chars": len(spec["text"]), "text": spec["text"]}


async def _local(spec: dict, out: Path) -> Path:
    voice = _local_voice(spec["speaker"])
    if not SAY or not voice:
        raise HTTPException(503, "No local voices on this machine")
    tmp = out.with_suffix(".tmp.m4a")
    proc = await asyncio.create_subprocess_exec(
        SAY, "-v", voice, "-r", str(LOCAL_RATE.get(spec["speaker"], 185)), "-o", str(tmp),
        "--file-format=m4af", "--data-format=aac",
        stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.PIPE)
    _, err = await asyncio.wait_for(proc.communicate(spec["text"].encode()), 60)
    if proc.returncode != 0 or not tmp.exists():
        raise HTTPException(502, f"say failed: {err.decode(errors='ignore')[:200]}")
    tmp.replace(out)
    return out


async def _openai_stream(spec: dict, out: Path) -> StreamingResponse | None:
    """Start an OpenAI TTS stream. None if OpenAI can't take it (the caller falls back)."""
    key = _openai_key()
    if not key:
        return None
    body = {"model": OPENAI_MODEL, "voice": spec["voice"], "input": spec["text"],
            "instructions": spec["instructions"], "response_format": "mp3"}
    client = httpx.AsyncClient(timeout=httpx.Timeout(60, connect=10))
    req = client.build_request("POST", "https://api.openai.com/v1/audio/speech", json=body,
                               headers={"Authorization": f"Bearer {key}", "User-Agent": settings.user_agent})
    try:
        resp = await client.send(req, stream=True)
    except httpx.HTTPError as exc:
        await client.aclose()
        log.warning("OpenAI TTS unreachable: %s", exc)
        return None
    if resp.status_code != 200:
        detail = (await resp.aread()).decode(errors="ignore")[:400]
        await resp.aclose()
        await client.aclose()
        if resp.status_code in (401, 403, 429) or "quota" in detail or "credit" in detail:
            _bench(f"{resp.status_code}: {detail}")
        elif resp.status_code == 400 and "voice" in detail and spec["voice"] != "alloy":
            return await _openai_stream({**spec, "voice": "alloy"}, out)
        else:
            log.warning("OpenAI TTS %s: %s", resp.status_code, detail)
        return None

    tmp = out.with_suffix(".part")

    async def body_iter():
        ok = False
        try:
            with tmp.open("wb") as f:
                async for chunk in resp.aiter_bytes():
                    f.write(chunk)
                    yield chunk
            ok = True
        finally:
            await resp.aclose()
            await client.aclose()
            if ok and tmp.exists() and tmp.stat().st_size > 1000:
                tmp.replace(out)
            elif tmp.exists():
                tmp.unlink(missing_ok=True)

    return StreamingResponse(body_iter(), media_type="audio/mpeg",
                             headers={"Cache-Control": "no-store", "X-Audio-Provider": "openai"})


def _cached(path: Path, mime: str, provider: str) -> FileResponse:
    return FileResponse(path, media_type=mime, headers={"Cache-Control": "private, max-age=86400",
                                                        "X-Audio-Provider": provider})


async def _serve(cid: str) -> FileResponse | StreamingResponse:
    meta, mp3, m4a = _paths(cid)
    stand_in = CACHE / f"{cid}.standin.m4a"  # a Mac voice standing in for an OpenAI clip
    if mp3.exists():
        return _cached(mp3, "audio/mpeg", "cache")
    if m4a.exists():
        return _cached(m4a, "audio/mp4", "cache")
    if not meta.exists():
        raise HTTPException(404, "unknown clip")
    spec = json.loads(meta.read_text())
    lock = _locks.setdefault(cid, asyncio.Lock())
    async with lock:
        if mp3.exists():
            return _cached(mp3, "audio/mpeg", "cache")
        if spec.get("engine") == "openai":
            if _openai_ready():
                streamed = await _openai_stream(spec, mp3)
                if streamed:
                    return streamed
            # OpenAI is out for now: serve the Mac's voice, but keep the clip open for OpenAI later.
            if not stand_in.exists():
                await _local(spec, stand_in)
            return _cached(stand_in, "audio/mp4", "local")
        await _local(spec, m4a)
    return _cached(m4a, "audio/mp4", "local")


@router.get("/status")
async def status() -> dict:
    engine = _engine()
    return {
        "engine": engine,
        "openai": "ready" if _openai_ready() else ("no key" if not _openai_key() else "benched"),
        "openai_reason": _bench_reason if not _openai_ready() and _openai_key() else None,
        "local": bool(SAY and _installed_local_voices()),
        "voices": {a.id: {"openai": OPENAI_VOICE.get(a.id), "local": _local_voice(a.id)} for a in ADVISORS}
        | {"cos": {"openai": OPENAI_VOICE["cos"], "local": _local_voice("cos")}},
    }


@router.post("/prepare")
async def prepare(line: Line) -> dict:
    return _register(_spec(line))


@router.post("/prepare-many")
async def prepare_many(lines: list[Line]) -> dict:
    if len(lines) > 40:
        raise HTTPException(400, "too many lines")
    return {"clips": [_register(_spec(x)) for x in lines]}


@router.get("/clip/{cid}")
async def clip(cid: str):
    if not re.fullmatch(r"[0-9a-f]{24}", cid):
        raise HTTPException(404, "unknown clip")
    return await _serve(cid)


@router.post("/speak")
async def speak(line: Line):
    return await _serve(_register(_spec(line))["id"])


def _cleanup_temp() -> None:
    for p in [*CACHE.glob("*.part"), *CACHE.glob("*.tmp.m4a")]:
        p.unlink(missing_ok=True)


if CACHE.exists():
    _cleanup_temp()
