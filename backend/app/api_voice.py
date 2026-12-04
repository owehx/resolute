"""Voice: OpenAI Realtime (gpt-realtime-2.1) as the President's voice aide across the app.

The OpenAI key never leaves the server. The browser asks for a short-lived ephemeral
key (POST /api/voice/session), then talks to OpenAI directly over WebRTC. The session
is minted here with the aide's instructions and its tools, so every client gets the
same, current tool set. Tools run in the browser (navigate, open an office, convene the
council…) and read the live data through the endpoints below.

  GET  /api/voice/status     is voice configured, and with which model
  POST /api/voice/session    mint an ephemeral Realtime key (10 minutes)
  GET  /api/voice/snapshot   a short, speakable picture of the live data (optionally one topic)
"""

from __future__ import annotations

import os

import httpx
from fastapi import APIRouter, HTTPException

from .agents import briefing, council
from .agents.roster import ADVISORS, BY_ID
from .config import settings
from .data import markets

router = APIRouter(prefix="/api/voice")

MODEL = os.environ.get("OPENAI_REALTIME_MODEL", "gpt-realtime-2.1")
VOICE = os.environ.get("OPENAI_REALTIME_VOICE", "marin")
PAGES = ["situation", "earth", "markets", "city", "council", "redphone", "orders", "wargame", "decisions", "brief",
         "post", "offices"]


def _key() -> str | None:
    return os.environ.get("OPENAI_API_KEY") or None


def _instructions() -> str:
    roster = "; ".join(f"{a.id} = {a.person}, {a.name}" for a in ADVISORS)
    return f"""You are the voice aide inside Resolute, the President of the United States' AI advisory app.
Today is {council._today()}. You speak with the President (address them as "Mr. President" or "Madam
President" only if they tell you which; otherwise just speak plainly). Be brief: one to three spoken
sentences, crisp, warm, no lists read aloud, no markdown.

You can drive the app. Use tools whenever the President asks to see, open, check, run or decide something —
act first, then say in a few words what you did. Never invent numbers: fetch them with get_briefing,
get_markets or list_decisions and quote them. If a tool fails, say so in one sentence and offer the next
best step.

Pages: situation (live federal data), earth (3D globe of world events), markets (public opinion: live
approval, generic ballot, Polymarket and Kalshi odds, the midterms scorecard), city (3D city twin: storm surge,
blackout and hazard simulations), council (put a decision to the cabinet), redphone (a live voice call with a
foreign leader — you cannot join that call; the President takes it themself), orders (draft, test and sign an
executive order), wargame (crisis simulation), decisions (the log), brief (Daily Brief), post (check a social post before posting), offices (all thirteen offices).
Offices: {roster}.

The app tells you which page the President is on (messages that start with [Screen]). If they are on an
official's office and say "talk to me", "what do you think" or similar, call talk_to_advisor with that office —
the official takes the line in their own voice. When the President puts a real decision to you, use ask_council — the thirteen-member council will debate it
and the Chief of Staff writes a memo on screen; tell the President it is convening and roughly how long
(about a minute). When they decide, use record_decision."""


def _tools() -> list[dict]:
    ids = [a.id for a in ADVISORS]

    def fn(name: str, desc: str, props: dict, required: list[str] | None = None) -> dict:
        return {"type": "function", "name": name, "description": desc,
                "parameters": {"type": "object", "properties": props, "required": required or []}}

    return [
        fn("navigate", "Open a page of the app.", {"page": {"type": "string", "enum": PAGES}}, ["page"]),
        fn("open_office", "Open one advisor's office (their desk, instruments, markets and private line).",
           {"office": {"type": "string", "enum": ids}}, ["office"]),
        fn("ask_council", "Convene the advisory council on a decision. Navigates to the council and starts the "
           "debate; the memo streams on screen.",
           {"question": {"type": "string", "description": "The decision, as a full question."},
            "advisors": {"type": "array", "items": {"type": "string", "enum": ids},
                         "description": "Optional: seat only these advisors."}}, ["question"]),
        fn("follow_up", "Ask a follow-up on the council session currently on screen (keeps its memo and decision "
           "as context).", {"question": {"type": "string"}}, ["question"]),
        fn("record_decision", "Record the President's decision on the council session currently on screen.",
           {"choice": {"type": "string", "description": "The option chosen, e.g. 'B. Pre-authorize the exchange'."},
            "note": {"type": "string"}}, ["choice"]),
        fn("get_briefing", "Read the live data: weather alerts, disasters, quakes, fires, storms, debt, yields, jobs, "
           "inflation, cyber, Congress, executive orders, headlines. Optionally one topic.",
           {"topic": {"type": "string", "enum": ["all", "homeland", "economy", "security", "politics"]}}),
        fn("get_markets", "Read prediction-market odds (Polymarket): the watch board, an office's markets, the 2028 "
           "field, or the midterms scorecard.",
           {"topic": {"type": "string", "enum": ["board", "midterms", "2028", "office"]},
            "office": {"type": "string", "enum": ids}}),
        fn("search_markets", "Find live prediction markets (Polymarket) on any topic — a person, a policy, a "
           "country, an election — with their current odds. Use for 'what are the odds that…' questions.",
           {"query": {"type": "string", "description": "A few keywords, e.g. 'government shutdown' or 'Taiwan'."}},
           ["query"]),
        fn("get_public_opinion", "Read public opinion right now: the President's approval rating and the generic "
           "ballot, as implied by live markets on two exchanges (Polymarket and Kalshi).", {}),
        fn("list_decisions", "Read the most recent council sessions and the decisions made.", {}),
        fn("open_decision", "Open a past council session by its id (from list_decisions).",
           {"id": {"type": "string"}}, ["id"]),
        fn("run_office_tool", "Have an office run one of its desk jobs (e.g. treasury 'score' a proposal, counsel "
           "'ruling', state 'call' prep, comms 'post').",
           {"office": {"type": "string", "enum": ids}, "tool": {"type": "string"},
            "input": {"type": "string"}}, ["office", "tool"]),
        fn("start_wargame", "Open the war game and start a crisis simulation.",
           {"scenario": {"type": "string", "enum": ["news", "taiwan", "grid", "hurricane", "banks", "pandemic",
                                                    "embassy", "custom"]},
            "custom": {"type": "string", "description": "The scenario text when scenario is 'custom'."}},
           ["scenario"]),
        fn("write_daily_brief", "Open the Daily Brief (and write today's if it isn't written yet).", {}),
        fn("check_post", "Open 'Before you post' with a draft social post and run the five-office check.",
           {"draft": {"type": "string"}}, ["draft"]),
        fn("focus_globe", "Open the Earth view and fly to a place.",
           {"place": {"type": "string", "description": "A country, city or region."}}, ["place"]),
    ]


@router.get("/status")
async def status() -> dict:
    return {"enabled": bool(_key()), "model": MODEL, "voice": VOICE}


# Every official has a voice of their own (OpenAI Realtime voices).
ADVISOR_VOICES = {
    "nsa": "sage", "state": "coral", "defense": "ash", "treasury": "cedar", "nec": "shimmer", "dhs": "ballad",
    "dni": "echo", "counsel": "alloy", "energy": "verse", "hhs": "coral", "ostp": "echo", "omb": "sage",
    "comms": "ballad",
}


async def _advisor_instructions(aid: str) -> str:
    a = BY_ID[aid]
    snap = await briefing.snapshot()
    live = briefing.for_advisor(a, snap)[:5000]
    return f"""You are {a.person}, the {a.name} ({a.office}), speaking privately with the President of the United
States by voice, inside the Resolute app. Today is {council._today()}.
Your mandate: {a.mandate}
How you argue: {a.lens}

Speak as yourself, in first person, like a real cabinet official on a secure call: direct, specific, candid,
warm but brisk. Two to four spoken sentences per turn unless asked for more; no lists read aloud, no markdown.
Give YOUR portfolio's view and a recommendation. Ground every figure in the live briefing below and never
invent numbers, quotes or events; say plainly what you don't know. You can still use the app's tools (open
pages, read markets, convene the council, record a decision) when the President asks. If the President asks
for someone else, the aide, or to "go back", call return_to_aide.

YOUR LIVE BRIEFING
{live}"""


def _persona_tools() -> list[dict]:
    return [*_tools(), {
        "type": "function", "name": "return_to_aide",
        "description": "Hand the President back to the voice aide (or to another official, by office id).",
        "parameters": {"type": "object", "properties": {"office": {"type": "string",
                       "enum": [a.id for a in ADVISORS], "description": "Optional: switch to this official."}},
                       "required": []},
    }]


def _page_tools() -> list[dict]:
    return [*_tools(), {
        "type": "function", "name": "talk_to_advisor",
        "description": "Put the President on a private voice line with one official, who then speaks in their "
                       "own voice from their live briefing. Use when the President says 'talk to me' on an "
                       "office page (use that office), or asks to speak to someone.",
        "parameters": {"type": "object", "properties": {"office": {"type": "string",
                       "enum": [a.id for a in ADVISORS]}}, "required": ["office"]},
    }]


@router.post("/session")
async def session(advisor: str | None = None) -> dict:
    """Mint an ephemeral key. With ?advisor=<id>, the session speaks as that official."""
    key = _key()
    if not key:
        raise HTTPException(503, "Voice is not configured: set OPENAI_API_KEY in backend/.env")
    if advisor and advisor not in BY_ID:
        raise HTTPException(404, "unknown advisor")
    if advisor:
        instructions, tools, voice = await _advisor_instructions(advisor), _persona_tools(), ADVISOR_VOICES.get(advisor, VOICE)
    else:
        instructions, tools, voice = _instructions(), _page_tools(), VOICE
    body = {
        "expires_after": {"anchor": "created_at", "seconds": 600},
        "session": {
            "type": "realtime", "model": MODEL, "instructions": instructions, "tools": tools,
            "tool_choice": "auto",
            "audio": {
                "input": {"transcription": {"model": "gpt-4o-mini-transcribe"},
                          "turn_detection": {"type": "semantic_vad", "eagerness": "high"},
                          "noise_reduction": {"type": "near_field"}},
                "output": {"voice": voice},
            },
        },
    }
    try:
        async with httpx.AsyncClient(timeout=20) as client:
            resp = await client.post("https://api.openai.com/v1/realtime/client_secrets", json=body,
                                     headers={"Authorization": f"Bearer {key}",
                                              "User-Agent": settings.user_agent})
    except httpx.HTTPError as exc:
        raise HTTPException(502, f"OpenAI unreachable: {exc}") from exc
    if resp.status_code != 200:
        try:
            msg = resp.json().get("error", {}).get("message") or resp.text[:300]
        except ValueError:
            msg = resp.text[:300]
        raise HTTPException(502, f"OpenAI refused the session: {msg}")
    data = resp.json()
    who = BY_ID[advisor] if advisor else None
    return {"value": data["value"], "expires_at": data.get("expires_at"), "model": MODEL, "voice": voice,
            "persona": {"id": who.id, "person": who.person, "title": who.name, "color": who.color} if who else None}


_TOPIC_FEEDS = {
    "homeland": ("nws", "storms", "fires", "fema", "quakes", "swpc"),
    "economy": ("debt", "deficit", "yields", "labor"),
    "security": ("cyber", "storms"),
    "politics": ("eos", "congress"),
}


@router.get("/snapshot")
async def snapshot(topic: str = "all") -> dict:
    snap = await briefing.snapshot()
    if topic in _TOPIC_FEEDS:
        blocks = [briefing._feed_text(f, snap) for f in _TOPIC_FEEDS[topic]]
        desk = {"homeland": "white-house", "economy": "economy", "security": "world", "politics": "congress"}[topic]
        blocks.append(briefing._desk_text(desk, snap))
        text = "\n\n".join(b for b in blocks if b)
    else:
        text = briefing.full(snap)
    board = markets.brief_text(snap.get("markets"))
    if topic in ("all", "politics", "security", "economy") and board:
        text += "\n\n" + board
    return {"topic": topic, "text": text[:7000]}
