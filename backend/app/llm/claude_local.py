"""Claude through the locally installed Claude Code CLI.

No API key lives in this project: the CLI is already signed in on this Mac, and
each call runs it headless (`claude -p`) with tools switched off, our own system
prompt, and token-level streaming (`--include-partial-messages`).
"""

from __future__ import annotations

import asyncio
import json
import tempfile
from collections.abc import AsyncIterator

from ..config import settings
from .base import LLMError, LLMProvider

# An empty working directory, so the CLI never picks up a CLAUDE.md or project
# settings from wherever the server happens to be started.
_SANDBOX = tempfile.mkdtemp(prefix="resolute-claude-")


class ClaudeLocalProvider(LLMProvider):
    name = "claude-local"

    def __init__(self) -> None:
        self.model = settings.claude_model

    async def stream(self, system: str, prompt: str, *, fast: bool = False) -> AsyncIterator[str]:
        model = settings.claude_fast if fast else settings.claude_model
        proc = await asyncio.create_subprocess_exec(
            settings.claude_bin, "-p",
            "--model", model,
            "--system-prompt", system,
            "--tools", "",
            "--no-session-persistence",
            "--output-format", "stream-json",
            "--verbose",
            "--include-partial-messages",
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            cwd=_SANDBOX,
            limit=2**22,
        )
        assert proc.stdin and proc.stdout
        proc.stdin.write(prompt.encode())
        await proc.stdin.drain()
        proc.stdin.close()

        streamed = False
        try:
            async for raw in proc.stdout:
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
                    if event.get("type") == "content_block_delta" and delta.get("type") == "text_delta":
                        streamed = True
                        yield delta["text"]
                elif kind == "result":
                    if msg.get("is_error"):
                        raise LLMError(str(msg.get("result") or "Claude returned an error"))
                    if not streamed and msg.get("result"):
                        yield msg["result"]
        finally:
            if proc.returncode is None:
                try:
                    proc.kill()
                except ProcessLookupError:
                    pass
            await proc.wait()

        if proc.returncode not in (0, None, -9) and not streamed:
            err = (await proc.stderr.read()).decode(errors="ignore") if proc.stderr else ""
            raise LLMError(err.strip() or f"claude exited with {proc.returncode}")
