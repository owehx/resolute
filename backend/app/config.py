"""Runtime settings, read once from the environment (and backend/.env).

LLM_PROVIDER             auto (default: Claude, then Codex) | claude-local | codex-local | gemini
CLAUDE_CODE_OAUTH_TOKEN  Claude Code OAuth token (`claude setup-token`); handed to the CLI
CLAUDE_BIN               path to the Claude Code CLI (default: first `claude` found)
CLAUDE_FAST              model for routing                         (default: claude-opus-5-5)
CLAUDE_MODEL             model for advisors, debate, desks, chat   (default: claude-opus-5-5)
CLAUDE_DEEP              model for the decision memo and the PDB   (default: claude-opus-5-5)
RESOLUTE_EFFORT          effort for fast + standard calls          (default: low)
RESOLUTE_DEEP_EFFORT     effort for deep calls                     (default: medium)
LLM_TIMEOUT              seconds a call may go silent before it is killed (default: 120)
GEMINI_API_KEY           required when LLM_PROVIDER=gemini
GEMINI_MODEL             default: gemini-2.5-flash
MAX_PARALLEL             advisors deliberating at once (default: 8)
RESOLUTE_DB              where sessions, briefs and documents are kept (default: var/resolute.db)
"""

from __future__ import annotations

import os
import shutil
from dataclasses import dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def _load_dotenv() -> None:
    """KEY=VALUE lines from backend/.env, then ./.env. Real environment variables win."""
    for path in (ROOT / "backend" / ".env", ROOT / ".env"):
        if not path.is_file():
            continue
        for raw in path.read_text().splitlines():
            line = raw.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, _, value = line.partition("=")
            key = key.strip().removeprefix("export ").strip()
            value = value.split(" #", 1)[0].strip().strip("'\"")
            if key and value and key not in os.environ:
                os.environ[key] = value


_load_dotenv()


def _claude_bin() -> str:
    explicit = os.environ.get("CLAUDE_BIN")
    if explicit:
        return explicit
    for candidate in (str(Path.home() / ".local/bin/claude"), "/opt/homebrew/bin/claude",
                      shutil.which("claude")):
        if candidate and Path(candidate).exists():
            return candidate
    return "claude"


@dataclass(frozen=True)
class Settings:
    provider: str = os.environ.get("LLM_PROVIDER", "auto")
    claude_bin: str = _claude_bin()
    claude_token: str | None = os.environ.get("CLAUDE_CODE_OAUTH_TOKEN") or None
    claude_fast: str = os.environ.get("CLAUDE_FAST", "claude-opus-5-5")
    claude_model: str = os.environ.get("CLAUDE_MODEL", "claude-opus-5-5")
    claude_deep: str = os.environ.get("CLAUDE_DEEP", "claude-opus-5-5")
    claude_effort: str = os.environ.get("RESOLUTE_EFFORT", "low")
    claude_deep_effort: str = os.environ.get("RESOLUTE_DEEP_EFFORT", "medium")
    llm_timeout: float = float(os.environ.get("LLM_TIMEOUT", "120"))
    gemini_key: str | None = os.environ.get("GEMINI_API_KEY")
    gemini_model: str = os.environ.get("GEMINI_MODEL", "gemini-2.5-flash")
    max_parallel: int = int(os.environ.get("MAX_PARALLEL", "8"))
    db_path: Path = Path(os.environ.get("RESOLUTE_DB") or ROOT / "var" / "resolute.db")
    user_agent: str = "Resolute/0.2 (Morgan State University COSC 490)"
    frontend_dist: Path = ROOT / "frontend" / "dist"


settings = Settings()
