"""The record. Every council session, every Daily Brief and every document an office
produces is kept in one SQLite file (var/resolute.db), so nothing the President asked
for is lost on a refresh, and past decisions can be reopened, followed up and audited.
"""

from __future__ import annotations

import json
import sqlite3
import threading
import time
import uuid
from typing import Any

from .config import settings

_lock = threading.Lock()
_conn: sqlite3.Connection | None = None

_SCHEMA = """
CREATE TABLE IF NOT EXISTS sessions (
    id         TEXT PRIMARY KEY,
    created_at REAL NOT NULL,
    parent_id  TEXT,
    question   TEXT NOT NULL,
    framing    TEXT,
    advisors   TEXT NOT NULL,          -- JSON list of ids, in seating order
    positions  TEXT NOT NULL,          -- JSON {id: {stance, confidence, text}}
    exchanges  TEXT NOT NULL,          -- JSON [{from, to, text}]
    memo       TEXT NOT NULL,
    options    TEXT NOT NULL,          -- JSON [option names] from the memo's table
    tally      TEXT NOT NULL,          -- JSON {SUPPORT, OPPOSE, CONDITIONAL}
    confidence INTEGER,
    seconds    REAL,
    engine     TEXT,
    decision   TEXT                    -- JSON {choice, note, at} once the President decides
);
CREATE INDEX IF NOT EXISTS sessions_created ON sessions(created_at DESC);

CREATE TABLE IF NOT EXISTS briefs (
    day        TEXT PRIMARY KEY,       -- YYYY-MM-DD, Eastern
    created_at REAL NOT NULL,
    text       TEXT NOT NULL,
    engine     TEXT
);

CREATE TABLE IF NOT EXISTS documents (
    id         TEXT PRIMARY KEY,
    created_at REAL NOT NULL,
    office     TEXT NOT NULL,
    tool       TEXT NOT NULL,
    input      TEXT NOT NULL,
    kind       TEXT NOT NULL,
    data       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS documents_office ON documents(office, created_at DESC);
"""


def db() -> sqlite3.Connection:
    global _conn
    if _conn is None:
        settings.db_path.parent.mkdir(parents=True, exist_ok=True)
        _conn = sqlite3.connect(settings.db_path, check_same_thread=False)
        _conn.row_factory = sqlite3.Row
        _conn.execute("PRAGMA journal_mode=WAL")
        _conn.executescript(_SCHEMA)
    return _conn


def _run(sql: str, args: tuple = ()) -> list[sqlite3.Row]:
    with _lock:
        cur = db().execute(sql, args)
        rows = cur.fetchall()
        db().commit()
        return rows


_JSON = ("advisors", "positions", "exchanges", "options", "tally", "decision", "data")


def _row(r: sqlite3.Row) -> dict[str, Any]:
    out = dict(r)
    for k in _JSON:
        if k in out and isinstance(out[k], str):
            out[k] = json.loads(out[k])
    return out


# ── Council sessions ─────────────────────────────────────────────────────────

def save_session(s: dict[str, Any]) -> None:
    _run(
        """INSERT OR REPLACE INTO sessions (id, created_at, parent_id, question, framing, advisors,
           positions, exchanges, memo, options, tally, confidence, seconds, engine, decision)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
        (s["id"], s.get("created_at", time.time()), s.get("parent_id"), s["question"], s.get("framing"),
         json.dumps(s["advisors"]), json.dumps(s["positions"]), json.dumps(s["exchanges"]), s["memo"],
         json.dumps(s.get("options", [])), json.dumps(s.get("tally", {})), s.get("confidence"),
         s.get("seconds"), s.get("engine"), json.dumps(s["decision"]) if s.get("decision") else None),
    )


def get_session(sid: str) -> dict[str, Any] | None:
    rows = _run("SELECT * FROM sessions WHERE id = ?", (sid,))
    return _row(rows[0]) if rows else None


def list_sessions(limit: int = 200) -> list[dict[str, Any]]:
    rows = _run(
        """SELECT id, created_at, parent_id, question, framing, advisors, tally, confidence, seconds,
                  engine, decision, options, substr(memo, 1, 600) AS memo
           FROM sessions ORDER BY created_at DESC LIMIT ?""", (limit,))
    return [_row(r) for r in rows]


def decide(sid: str, choice: str, note: str = "") -> dict[str, Any] | None:
    decision = {"choice": choice, "note": note, "at": time.time()}
    _run("UPDATE sessions SET decision = ? WHERE id = ?", (json.dumps(decision), sid))
    return get_session(sid)


def undecide(sid: str) -> None:
    _run("UPDATE sessions SET decision = NULL WHERE id = ?", (sid,))


def delete_session(sid: str) -> None:
    _run("DELETE FROM sessions WHERE id = ?", (sid,))


def thread(sid: str) -> list[dict[str, Any]]:
    """The chain of sessions this one follows up on, oldest first, ending with it."""
    chain: list[dict[str, Any]] = []
    seen: set[str] = set()
    cur = get_session(sid)
    while cur and cur["id"] not in seen and len(chain) < 8:
        seen.add(cur["id"])
        chain.append(cur)
        cur = get_session(cur["parent_id"]) if cur.get("parent_id") else None
    return list(reversed(chain))


# ── Daily Briefs ─────────────────────────────────────────────────────────────

def save_brief(day: str, text: str, engine: str | None) -> None:
    _run("INSERT OR REPLACE INTO briefs (day, created_at, text, engine) VALUES (?,?,?,?)",
         (day, time.time(), text, engine))


def get_brief(day: str) -> dict[str, Any] | None:
    rows = _run("SELECT * FROM briefs WHERE day = ?", (day,))
    return dict(rows[0]) if rows else None


def list_briefs(limit: int = 30) -> list[dict[str, Any]]:
    return [dict(r) for r in _run("SELECT day, created_at, engine FROM briefs ORDER BY day DESC LIMIT ?",
                                  (limit,))]


# ── Office documents ─────────────────────────────────────────────────────────

def save_document(office: str, tool: str, text: str, kind: str, data: dict) -> str:
    did = uuid.uuid4().hex[:12]
    _run("INSERT INTO documents (id, created_at, office, tool, input, kind, data) VALUES (?,?,?,?,?,?,?)",
         (did, time.time(), office, tool, text, kind, json.dumps(data)))
    return did


def list_documents(office: str, limit: int = 30) -> list[dict[str, Any]]:
    rows = _run("SELECT * FROM documents WHERE office = ? ORDER BY created_at DESC LIMIT ?", (office, limit))
    return [_row(r) for r in rows]


def delete_document(did: str) -> None:
    _run("DELETE FROM documents WHERE id = ?", (did,))


def counts() -> dict[str, int]:
    out = {}
    for table in ("sessions", "briefs", "documents"):
        out[table] = _run(f"SELECT COUNT(*) AS n FROM {table}")[0]["n"]
    out["decided"] = _run("SELECT COUNT(*) AS n FROM sessions WHERE decision IS NOT NULL")[0]["n"]
    return out
