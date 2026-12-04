"""Claude through the Claude Code CLI, run headless (`claude -p`).

Credentials: CLAUDE_CODE_OAUTH_TOKEN (from `claude setup-token`, kept in backend/.env)
is handed to the CLI, so the council works on any machine with the CLI installed and
no interactive login. Without a token, the CLI's own sign-in is used.

Each call runs with tools switched off, our own system prompt, no MCP servers and no
skills — a bare call is ~700 tokens of overhead instead of ~50,000 — and streams
tokens (`--include-partial-messages`).
"""

from __future__ import annotations

import asyncio
import json
import os
import tempfile
import time
from collections.abc import AsyncIterator

from ..config import settings
from .base import LLMError, LLMProvider, Tier

# An empty working directory, so the CLI never picks up a CLAUDE.md or project
# settings from wherever the server happens to be started.
_SANDBOX = tempfile.mkdtemp(prefix="resolute-claude-")

# Errors worth one quiet retry (overloaded API, dropped connection). Quota and auth
# errors are not retried here; the fallback provider handles those.
_TRANSIENT = ("overloaded", "529", "500", "502", "503", "timeout", "timed out", "connection",
              "econnreset", "socket")


class ClaudeLocalProvider(LLMProvider):
    name = "claude-local"

    def __init__(self) -> None:
        self.model = settings.claude_model
        self.calls = 0
        self.last_ok: float | None = None
        self.last_error: str | None = None
        self.models_seen: set[str] = set()

    def _env(self) -> dict[str, str]:
        # Never let the parent's Claude Code session (if the server was started from one)
        # leak into the child: it would change the child's effort, entrypoint and limits.
        env = {k: v for k, v in os.environ.items()
               if not (k.startswith("CLAUDE_CODE_") or k in ("CLAUDECODE", "CLAUDE_PID", "CLAUDE_EFFORT"))
               or k == "CLAUDE_CODE_OAUTH_TOKEN"}
        if settings.claude_token:
            env["CLAUDE_CODE_OAUTH_TOKEN"] = settings.claude_token
            # An API key in the environment would shadow the OAuth token.
            env.pop("ANTHROPIC_API_KEY", None)
            env.pop("ANTHROPIC_AUTH_TOKEN", None)
        env.setdefault("DISABLE_AUTOUPDATER", "1")
        return env

    def _plan(self, tier: Tier) -> tuple[str, str]:
        if tier == "fast":
            return settings.claude_fast, settings.claude_effort
        if tier == "deep":
            return settings.claude_deep, settings.claude_deep_effort
        return settings.claude_model, settings.claude_effort

    def describe(self) -> dict:
        return {
            "engine": self.name,
            "model": self.model,
            "auth": "token" if settings.claude_token else "cli-login",
            "tiers": {
                "fast": f"{settings.claude_fast} · {settings.claude_effort}",
                "standard": f"{settings.claude_model} · {settings.claude_effort}",
                "deep": f"{settings.claude_deep} · {settings.claude_deep_effort}",
            },
            "models_seen": sorted(self.models_seen),
            "calls": self.calls,
            "last_ok": self.last_ok,
            "last_error": self.last_error,
        }

    async def stream(self, system: str, prompt: str, *, tier: Tier = "standard") -> AsyncIterator[str]:
        for attempt in range(2):
            started = False
            try:
                async for delta in self._once(system, prompt, tier):
                    started = True
                    yield delta
                self.last_ok, self.last_error = time.time(), None
                return
            except LLMError as exc:
                self.last_error = str(exc)[:300]
                if started or attempt or not any(w in str(exc).lower() for w in _TRANSIENT):
                    raise
                await asyncio.sleep(1.5)

    async def _once(self, system: str, prompt: str, tier: Tier) -> AsyncIterator[str]:
        model, effort = self._plan(tier)
        self.calls += 1
        try:
            proc = await asyncio.create_subprocess_exec(
                settings.claude_bin, "-p",
                "--model", model,
                "--effort", effort,
                "--system-prompt", system,
                "--tools", "",
                "--strict-mcp-config",
                "--disable-slash-commands",
                "--no-session-persistence",
                "--output-format", "stream-json",
                "--verbose",
                "--include-partial-messages",
                stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
                cwd=_SANDBOX,
                env=self._env(),
                limit=2**22,
            )
        except FileNotFoundError as exc:
            raise LLMError(f"Claude Code CLI not found at {settings.claude_bin}") from exc
        assert proc.stdin and proc.stdout and proc.stderr
        proc.stdin.write(prompt.encode())
        await proc.stdin.drain()
        proc.stdin.close()
        # Drain stderr alongside stdout so a chatty CLI can never fill the pipe and stall.
        err_task = asyncio.create_task(proc.stderr.read())

        streamed = False
        emitted = ""  # every character handed to the caller so far
        replay: str | None = None  # text of a restarted attempt, while it catches up
        try:
            while True:
                try:
                    raw = await asyncio.wait_for(proc.stdout.readline(), settings.llm_timeout)
                except TimeoutError as exc:
                    raise LLMError(f"Claude went silent for {settings.llm_timeout:.0f}s (timeout)") from exc
                if not raw:
                    break
                line = raw.strip()
                if not line:
                    continue
                try:
                    msg = json.loads(line)
                except json.JSONDecodeError:
                    continue
                kind = msg.get("type")
                if kind == "stream_event":
                    event = msg.get("event", {})
                    delta = event.get("delta", {})
                    if event.get("type") == "message_start" and emitted:
                        # The CLI retried the request mid-stream and the model starts over.
                        # Swallow the replay until it passes what the caller already has.
                        replay = ""
                    elif event.get("type") == "content_block_delta" and delta.get("type") == "text_delta":
                        streamed = True
                        if replay is None:
                            emitted += delta["text"]
                            yield delta["text"]
                        else:
                            replay += delta["text"]
                            if len(replay) > len(emitted):
                                fresh = replay[len(emitted):]
                                emitted, replay = replay, None
                                yield fresh
                elif kind == "result":
                    self.models_seen.update(msg.get("modelUsage") or {})
                    if msg.get("is_error"):
                        raise LLMError(str(msg.get("result") or "Claude returned an error"))
                    if not streamed and msg.get("result"):
                        yield msg["result"]
                        streamed = True
        finally:
            if proc.returncode is None:
                try:
                    proc.kill()
                except ProcessLookupError:
                    pass
            await proc.wait()

        err = (await err_task).decode(errors="ignore").strip()
        if proc.returncode not in (0, None, -9) and not streamed:
            raise LLMError(err[-500:] or f"claude exited with {proc.returncode}")
        if not streamed:
            raise LLMError(err[-500:] or "Claude returned an empty answer")
