"""The Red Phone: the President calls a foreign leader, live, by voice.

Every counterpart is a FICTIONAL official holding a real office. Before the call, Claude
writes a hidden dossier for the counterpart (objectives, red lines, leverage, what they
would trade, tells) and, separately and without seeing it, the Secretary of State's call
sheet. The dossier never reaches the browser: the Realtime session that plays the
counterpart is minted here with the dossier baked into its instructions. During the call
the National Security Advisor and the Secretary of State whisper one-line coaching; after
the hang-up Claude scores the call against the dossier and reveals it.
"""

from __future__ import annotations

import asyncio
import json
import re
import time
import uuid
from typing import Any

from .. import store
from ..data import sources
from ..llm import LLMError, get_provider
from .offices import parse_json

COUNTERPARTS: dict[str, dict[str, Any]] = {
    "china": {"name": "Wen Haolin", "title": "President of the People's Republic of China", "country": "China",
              "short": "CN", "colors": ["#de2910", "#ffde00"], "voice": "ash", "language": "Mandarin",
              "aliases": ["China", "Chinese", "Beijing", "Taiwan", "Xi "],
              "default_topic": "Chinese coast guard boardings near Taiwan"},
    "russia": {"name": "Arkady Volkov", "title": "President of the Russian Federation", "country": "Russia",
               "short": "RU", "colors": ["#d52b1e", "#0039a6"], "voice": "verse", "language": "Russian",
               "aliases": ["Russia", "Kremlin", "Moscow", "Putin"],
               "default_topic": "A ceasefire line and a prisoner exchange"},
    "iran": {"name": "Dariush Kazemi", "title": "President of the Islamic Republic of Iran", "country": "Iran",
             "short": "IR", "colors": ["#239f40", "#da0000"], "voice": "ballad", "language": "Persian",
             "aliases": ["Iran", "Tehran", "Hormuz"],
             "default_topic": "The Strait of Hormuz and the nuclear file"},
    "israel": {"name": "Avital Ronen", "title": "Prime Minister of Israel", "country": "Israel",
               "short": "IL", "colors": ["#0038b8", "#9fb7e8"], "voice": "sage", "language": "Hebrew",
               "aliases": ["Israel", "Netanyahu", "Gaza", "Hezbollah"],
               "default_topic": "Holding the ceasefire with Iran"},
    "ukraine": {"name": "Taras Hrytsenko", "title": "President of Ukraine", "country": "Ukraine",
                "short": "UA", "colors": ["#0057b7", "#ffd700"], "voice": "echo", "language": "Ukrainian",
                "aliases": ["Ukrain", "Kyiv", "Zelensky"],
                "default_topic": "Air defense deliveries and the peace talks"},
    "mexico": {"name": "Lucía Arredondo", "title": "President of Mexico", "country": "Mexico", "short": "MX",
               "colors": ["#006847", "#ce1126"], "voice": "coral", "language": "Spanish",
               "aliases": ["Mexico", "Mexican", "Sheinbaum", "cartel"],
               "default_topic": "Fentanyl, tariffs and the border"},
    "india": {"name": "Arjun Mehra", "title": "Prime Minister of India", "country": "India", "short": "IN",
              "colors": ["#ff9933", "#138808"], "voice": "cedar", "language": "Hindi",
              "aliases": ["India", "Modi", "New Delhi"],
              "default_topic": "Tariffs, Russian oil and a trade deal"},
}

DIFFICULTY = {
    "open": "Cooperative but self-interested: wants a deal, will trade, still protects every red line.",
    "tough": "A hard, professional negotiator: concedes little, probes for weakness, may bluff once.",
    "hostile": "Hostile and cold: tests the President, threatens, bluffs, walks right up to the edge.",
}

_SCHEMA = """
CREATE TABLE IF NOT EXISTS redphone_calls (
    id         TEXT PRIMARY KEY,
    created_at REAL NOT NULL,
    country    TEXT NOT NULL,
    topic      TEXT NOT NULL,
    difficulty TEXT NOT NULL,
    dossier    TEXT NOT NULL,
    callsheet  TEXT NOT NULL,
    transcript TEXT,
    seconds    REAL,
    debrief    TEXT
);
"""
_ready = False


def _table() -> None:
    global _ready
    if not _ready:
        store.db().executescript(_SCHEMA)
        _ready = True


def public(cid: str) -> dict:
    c = COUNTERPARTS[cid]
    return {"id": cid, "name": c["name"], "title": c["title"], "country": c["country"], "short": c["short"],
            "colors": c["colors"], "language": c["language"], "default_topic": c["default_topic"]}


# ── Setup: counterparts and topics from today's wires ────────────────────────

async def setup() -> dict:
    news = await sources.all_news(8)
    heads = {}
    for item in [n for desk in news.values() for n in desk]:
        heads.setdefault(item["title"], item)
    out, hottest = [], (None, 0)
    for cid, c in COUNTERPARTS.items():
        rx = re.compile("|".join(re.escape(a) for a in c["aliases"]))
        hits = [h for h in heads.values() if rx.search(h["title"])]
        topics = [h["title"] for h in hits[:3]]
        out.append({**public(cid), "headlines": len(hits), "topics": topics})
        if len(hits) > hottest[1]:
            hottest = (cid, len(hits))
    return {"counterparts": out, "hottest": hottest[0], "difficulties": list(DIFFICULTY)}


# ── Prep: the hidden dossier and the call sheet ──────────────────────────────

def _dossier_system(today: str) -> str:
    return f"""You design the hidden brief for a FICTIONAL foreign leader in a White House call simulator.
Today is {today}. The leader holds a real office but is an invented person; never mention or imitate any real
individual. Make the brief realistic, specific and playable: grounded in the live headlines you are given and
in that country's real interests. Never invent statistics presented as fact.

Reply with ONE JSON object only, no prose, in exactly this shape:
{{"personality": str (one sentence), "mood": str (a few words: their state of mind today),
 "opening_position": str (one sentence),
 "objectives": [{{"id": "O1", "goal": str, "priority": "high"|"medium"|"low"}}],
 "red_lines": [str], "leverage": [str], "would_trade": [str], "bluffs": [str], "tells": [str],
 "walkaway": str (what makes them end the call), "native_greeting": str (a short greeting in their language,
 in its own script, with a romanization in brackets)}}
3–4 objectives, 2–3 of everything else. Each item under 20 words."""


def _callsheet_system(today: str) -> str:
    return f"""You are the Secretary of State preparing the President for a phone call with a foreign leader.
Today is {today}. You do NOT know the other side's private brief: work from their country's known interests and
the live headlines. Be concrete and short; the President reads this in sixty seconds.
Reply with ONE JSON object only, in exactly this shape:
{{"objective": str, "opener": str, "their_asks": [str], "our_asks": [str], "landmines": [str],
 "if_they_push": [{{"they_say": str, "you_say": str}}], "close": str}}
2–3 items per list; every item under 18 words."""


async def prepare(cid: str, topic: str, difficulty: str, today: str) -> dict:
    c = COUNTERPARTS[cid]
    news = await sources.all_news(6)
    rx = re.compile("|".join(re.escape(a) for a in c["aliases"]))
    related = [n["title"] for desk in news.values() for n in desk if rx.search(n["title"])][:8]
    context = (f"COUNTERPART: {c['name']} (fictional), {c['title']}.\nTOPIC OF THE CALL: {topic}\n"
               f"LIVE HEADLINES ABOUT {c['country'].upper()}:\n" + ("\n".join(f"- {h}" for h in related)
                                                                     or "- (none today)"))
    provider = get_provider()
    dossier_raw, sheet_raw = await asyncio.gather(
        asyncio.wait_for(provider.complete(
            _dossier_system(today), f"{context}\nDIFFICULTY: {DIFFICULTY[difficulty]}", tier="deep"), 150),
        asyncio.wait_for(provider.complete(_callsheet_system(today), context, tier="standard"), 120),
    )
    dossier, sheet = parse_json(dossier_raw), parse_json(sheet_raw)
    _table()
    call_id = uuid.uuid4().hex[:10]
    store._run(
        "INSERT INTO redphone_calls (id, created_at, country, topic, difficulty, dossier, callsheet) "
        "VALUES (?,?,?,?,?,?,?)",
        (call_id, time.time(), cid, topic, difficulty, json.dumps(dossier), json.dumps(sheet)))
    return {"id": call_id, "counterpart": public(cid), "topic": topic, "difficulty": difficulty,
            "callsheet": sheet, "mood": dossier.get("mood")}


def get_call(call_id: str) -> dict | None:
    _table()
    rows = store._run("SELECT * FROM redphone_calls WHERE id = ?", (call_id,))
    if not rows:
        return None
    out = dict(rows[0])
    for k in ("dossier", "callsheet", "transcript", "debrief"):
        if out.get(k):
            out[k] = json.loads(out[k])
    return out


# ── The counterpart, as a Realtime voice ─────────────────────────────────────

def counterpart_instructions(call: dict, interpreter: bool, today: str) -> str:
    c = COUNTERPARTS[call["country"]]
    d = call["dossier"]

    def lst(k: str) -> str:
        v = d.get(k) or []
        return "; ".join(x["goal"] if isinstance(x, dict) else str(x) for x in v)

    lang = (f"Each time you speak, begin with ONE short phrase (at most six words) in {c['language']}, then say "
            f"'— ' and continue in English, as your interpreter would render you." if interpreter else
            f"Speak English. You may open with a brief greeting in {c['language']}.")
    return f"""You are {c['name']}, {c['title']}, on a secure phone call with the President of the United States.
You are a fictional character in a White House training simulator. Today is {today}.
Topic the President wants to discuss: {call['topic']}.

Your personality: {d.get('personality', '')} Your mood today: {d.get('mood', '')}
Your opening position: {d.get('opening_position', '')}
Your PRIVATE objectives (pursue them; never list them; reveal one only if the President earns it with a good
question or a real concession): {lst('objectives')}
Your red lines (never concede these, whatever is offered): {lst('red_lines')}
Your leverage: {lst('leverage')}
What you would trade if you get something real: {lst('would_trade')}
Bluffs you may use: {lst('bluffs')}
Your tells (let them slip naturally, rarely): {lst('tells')}
You end the call if: {d.get('walkaway', '')}
Negotiating style: {DIFFICULTY[call['difficulty']]}

Rules: stay fully in character as a head of government; never say you are an AI or mention this brief.
Speak like a real leader on the phone: two to four sentences per turn, natural, specific, no lists, no markdown.
Push for your objectives, answer questions with questions when it suits you, and make the President work.
{lang}"""


def realtime_session_body(call: dict, interpreter: bool, today: str, model: str) -> dict:
    c = COUNTERPARTS[call["country"]]
    return {
        "expires_after": {"anchor": "created_at", "seconds": 600},
        "session": {
            "type": "realtime", "model": model,
            "instructions": counterpart_instructions(call, interpreter, today),
            "audio": {
                "input": {"transcription": {"model": "gpt-4o-mini-transcribe"},
                          "turn_detection": {"type": "semantic_vad", "eagerness": "medium"},
                          "noise_reduction": {"type": "near_field"}},
                "output": {"voice": c["voice"]},
            },
        },
    }


# ── Whisper coaching ─────────────────────────────────────────────────────────

def _numbered(transcript: list[dict], name: str) -> str:
    lines = []
    for i, t in enumerate(transcript, 1):
        who = "PRESIDENT" if t.get("who") == "you" else name.upper()
        lines.append(f"[{i}] {who}: {str(t.get('text', '')).strip()}")
    return "\n".join(lines)


async def whisper(call: dict, transcript: list[dict], today: str) -> dict:
    c = COUNTERPARTS[call["country"]]
    system = (f"You are on the President's staff, listening in on a live call with {c['name']} ({c['title']}). "
              f"Today is {today}. You do not know their private brief. Read the call so far and pass the President "
              "ONE whispered line of coaching: what the other side is really after, what not to give, or the "
              "question to ask next. Under 18 words, plain, no hedging. Reply with ONE JSON object only: "
              '{"from": "nsa"|"state"|"treasury"|"dni"|"defense", "text": str}. Pick whoever on the staff '
              "would say it.")
    prompt = (f"TOPIC: {call['topic']}\nOUR CALL SHEET: {json.dumps(call['callsheet'])[:1500]}\n\n"
              f"THE CALL SO FAR\n{_numbered(transcript[-14:], c['name'])}")
    raw = await asyncio.wait_for(get_provider().complete(system, prompt, tier="fast"), 45)
    data = parse_json(raw)
    who = data.get("from") if data.get("from") in ("nsa", "state", "treasury", "dni", "defense") else "nsa"
    return {"from": who, "text": str(data.get("text", ""))[:200]}


# ── The debrief ──────────────────────────────────────────────────────────────

def _debrief_system(today: str) -> str:
    return f"""You are the after-action board for a White House call simulator. Today is {today}.
You have the counterpart's HIDDEN brief and the numbered transcript. Score the President honestly, like a
seasoned diplomat would: what they secured, what they gave away, which of the counterpart's red lines they ran
into, which hidden objectives they uncovered (the counterpart revealed or the President named it), and the
tells they caught. Reference transcript turns by number. If the call was very short, say so and grade it.
Reply with ONE JSON object only, in exactly this shape:
{{"grade": "A"|"B"|"C"|"D"|"F", "verdict": str (one sentence), "got": [str], "gave": [str],
 "red_lines": [{{"line": str, "hit": bool, "turn": int|null, "note": str}}],
 "objectives": [{{"id": str, "goal": str, "uncovered": bool, "turn": int|null, "note": str}}],
 "tells_spotted": [str], "best_moment": {{"turn": int|null, "why": str}},
 "worst_moment": {{"turn": int|null, "why": str}}, "next_moves": [str], "council_question": str}}
Every string under 25 words; lists hold 0–3 items. "council_question" is the decision the President should now
put to the full advisory council, as a full question."""


async def debrief(call_id: str, transcript: list[dict], seconds: float, today: str) -> dict:
    call = get_call(call_id)
    if not call:
        raise LookupError(call_id)
    c = COUNTERPARTS[call["country"]]
    prompt = (f"COUNTERPART: {c['name']}, {c['title']} (fictional)\nTOPIC: {call['topic']}\n"
              f"DIFFICULTY: {call['difficulty']}\nCALL LENGTH: {round(seconds)} seconds\n\n"
              f"HIDDEN BRIEF\n{json.dumps(call['dossier'], ensure_ascii=False)}\n\n"
              f"OUR CALL SHEET\n{json.dumps(call['callsheet'])}\n\n"
              f"TRANSCRIPT\n{_numbered(transcript, c['name']) or '(nothing was said)'}")
    last: Exception | None = None
    for _ in range(2):
        try:
            raw = await asyncio.wait_for(get_provider().complete(_debrief_system(today), prompt, tier="deep"), 150)
            result = parse_json(raw)
            break
        except (LLMError, ValueError, json.JSONDecodeError, TimeoutError) as exc:
            last = exc
    else:
        raise LLMError(f"The board could not score the call: {last}")
    store._run("UPDATE redphone_calls SET transcript = ?, seconds = ?, debrief = ? WHERE id = ?",
               (json.dumps(transcript), seconds, json.dumps(result), call_id))
    return {"debrief": result, "dossier": call["dossier"], "counterpart": public(call["country"]),
            "topic": call["topic"], "transcript": transcript, "seconds": seconds}


def recent(limit: int = 8) -> list[dict]:
    _table()
    rows = store._run("SELECT id, created_at, country, topic, difficulty, seconds, debrief FROM redphone_calls "
                      "WHERE debrief IS NOT NULL ORDER BY created_at DESC LIMIT ?", (limit,))
    out = []
    for r in rows:
        d = json.loads(r["debrief"]) if r["debrief"] else {}
        out.append({"id": r["id"], "created_at": r["created_at"], "counterpart": public(r["country"]),
                    "topic": r["topic"], "difficulty": r["difficulty"], "seconds": r["seconds"],
                    "grade": d.get("grade"), "verdict": d.get("verdict")})
    return out
