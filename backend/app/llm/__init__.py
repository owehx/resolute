"""Model providers. Every provider streams plain text deltas, so agents never
care which model is underneath.

LLM_PROVIDER
  auto          (default) Claude Code CLI; if it is out of quota or signed out, Codex CLI
  claude-local  only the Claude Code CLI
  codex-local   only the Codex CLI (ChatGPT plan)
  gemini        Gemini API (needs GEMINI_API_KEY)
"""

from __future__ import annotations

import time
from collections.abc import AsyncIterator
from functools import lru_cache

from ..config import settings
from .base import LLMError, LLMProvider, Tier

_QUOTA_WORDS = ("limit", "quota", "rate", "usage", "credit", "resets", "log", "auth", "not found",
                "invalid", "expired", "401", "403")


class FallbackProvider(LLMProvider):
    """Claude first. The moment Claude reports it is out of quota (or cannot sign in),
    every call for the next hour goes to Codex — and the call that hit the wall is
    retried there, so nothing the President asked for is lost."""

    name = "auto"

    def __init__(self, primary: LLMProvider, backup: LLMProvider) -> None:
        self.primary, self.backup = primary, backup
        self._benched_until = 0.0
        self.bench_reason: str | None = None

    @property
    def active(self) -> LLMProvider:
        return self.backup if time.monotonic() < self._benched_until else self.primary

    @property
    def model(self) -> str:  # type: ignore[override]
        return self.active.model

    @property
    def engine(self) -> str:
        return self.active.name

    def describe(self) -> dict:
        info = self.active.describe()
        if self.active is self.backup:
            info["benched"] = {"engine": self.primary.name, "reason": self.bench_reason,
                               "minutes": round((self._benched_until - time.monotonic()) / 60)}
        info["fallback"] = self.backup.name
        return info

    def unbench(self) -> None:
        self._benched_until, self.bench_reason = 0.0, None

    async def stream(self, system: str, prompt: str, *, tier: Tier = "standard") -> AsyncIterator[str]:
        if self.active is self.primary:
            started = False
            try:
                async for delta in self.primary.stream(system, prompt, tier=tier):
                    started = True
                    yield delta
                return
            except LLMError as exc:
                if started:
                    raise
                # Out of quota or signed out: bench Claude for an hour. Anything else: just
                # retry this one call on the backup.
                if any(w in str(exc).lower() for w in _QUOTA_WORDS):
                    self._benched_until = time.monotonic() + 3600
                    self.bench_reason = str(exc)[:200]
        async for delta in self.backup.stream(system, prompt, tier=tier):
            yield delta


@lru_cache
def get_provider() -> LLMProvider:
    from .claude_local import ClaudeLocalProvider
    from .codex_local import CodexLocalProvider

    if settings.provider == "gemini":
        from .gemini import GeminiProvider

        return GeminiProvider()
    if settings.provider == "claude-local":
        return ClaudeLocalProvider()
    if settings.provider == "codex-local":
        return CodexLocalProvider()
    return FallbackProvider(ClaudeLocalProvider(), CodexLocalProvider())


def engine_name(p: LLMProvider) -> str:
    return getattr(p, "engine", p.name)


__all__ = ["LLMError", "LLMProvider", "Tier", "engine_name", "get_provider"]
