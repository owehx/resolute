"""Model providers. Every provider streams plain text deltas, so agents never
care which model is underneath.

LLM_PROVIDER
  auto          (default) local Claude; if its plan is out of quota, local Codex
  claude-local  only the Claude Code CLI
  codex-local   only the Codex CLI (ChatGPT plan)
  gemini        Gemini API (needs GEMINI_API_KEY)
"""

from __future__ import annotations

import time
from collections.abc import AsyncIterator
from functools import lru_cache

from ..config import settings
from .base import LLMError, LLMProvider

_QUOTA_WORDS = ("limit", "quota", "rate", "usage", "credit", "resets")


class FallbackProvider(LLMProvider):
    """Claude first. The moment Claude reports it is out of quota, every call for
    the next hour goes to Codex — and the call that hit the wall is retried there,
    so nothing the user asked for is lost."""

    name = "auto"

    def __init__(self, primary: LLMProvider, backup: LLMProvider) -> None:
        self.primary, self.backup = primary, backup
        self._benched_until = 0.0

    @property
    def active(self) -> LLMProvider:
        return self.backup if time.monotonic() < self._benched_until else self.primary

    @property
    def model(self) -> str:  # type: ignore[override]
        return self.active.model

    @property
    def engine(self) -> str:
        return self.active.name

    async def stream(self, system: str, prompt: str, *, fast: bool = False) -> AsyncIterator[str]:
        if self.active is self.primary:
            started = False
            try:
                async for delta in self.primary.stream(system, prompt, fast=fast):
                    started = True
                    yield delta
                return
            except LLMError as exc:
                if started:
                    raise
                # Out of quota or signed out: bench Claude for an hour. Anything else: just
                # retry this one call on the backup.
                if any(w in str(exc).lower() for w in _QUOTA_WORDS + ("log", "auth")):
                    self._benched_until = time.monotonic() + 3600
        async for delta in self.backup.stream(system, prompt, fast=fast):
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


__all__ = ["LLMError", "LLMProvider", "engine_name", "get_provider"]
