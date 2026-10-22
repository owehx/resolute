"""Runtime settings, read once from the environment.

LLM_PROVIDER    auto (default: Claude, then Codex) | claude-local | codex-local | gemini
CLAUDE_BIN      path to the Claude Code CLI (default: first `claude` on PATH)
CLAUDE_MODEL    model alias for advisors (default: sonnet)
CLAUDE_FAST     model alias for routing (default: haiku)
GEMINI_API_KEY  required when LLM_PROVIDER=gemini
GEMINI_MODEL    default: gemini-2.5-flash
MAX_PARALLEL    advisors deliberating at once (default: 6)
"""

from __future__ import annotations

import os
import shutil
from dataclasses import dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def _claude_bin() -> str:
    explicit = os.environ.get("CLAUDE_BIN")
    if explicit:
        return explicit
    for candidate in (shutil.which("claude"), "/opt/homebrew/bin/claude",
                      str(Path.home() / ".local/bin/claude")):
        if candidate and Path(candidate).exists():
            return candidate
    return "claude"


@dataclass(frozen=True)
class Settings:
    provider: str = os.environ.get("LLM_PROVIDER", "auto")
    claude_bin: str = _claude_bin()
    claude_model: str = os.environ.get("CLAUDE_MODEL", "sonnet")
    claude_fast: str = os.environ.get("CLAUDE_FAST", "haiku")
    gemini_key: str | None = os.environ.get("GEMINI_API_KEY")
    gemini_model: str = os.environ.get("GEMINI_MODEL", "gemini-2.5-flash")
    max_parallel: int = int(os.environ.get("MAX_PARALLEL", "6"))
    user_agent: str = "Resolute/0.1 (Morgan State University COSC 490)"
    frontend_dist: Path = ROOT / "frontend" / "dist"


settings = Settings()
