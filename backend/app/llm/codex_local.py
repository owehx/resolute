"""GPT through the locally installed Codex CLI, on the ChatGPT plan it is signed into.

`codex exec --json` reports whole messages rather than tokens, so the finished
text is released word by word to keep the council's streaming feel identical
across engines.
"""

from __future__ import annotations

import asyncio
import json
import os
import re
import shutil
import tempfile
from collections.abc import AsyncIterator

from .base import LLMError, LLMProvider, Tier

_SANDBOX = tempfile.mkdtemp(prefix="resolute-codex-")
_BIN = os.environ.get("CODEX_BIN") or shutil.which("codex") or "/opt/homebrew/bin/codex"


class CodexLocalProvider(LLMProvider):
    name = "codex-local"

    def __init__(self) -> None:
        self.model = os.environ.get("CODEX_MODEL", "gpt-5 (ChatGPT plan)")

    async def stream(self, system: str, prompt: str, *, tier: Tier = "standard") -> AsyncIterator[str]:
        fast = tier == "fast"
        args = [_BIN, "exec", "--skip-git-repo-check", "--ephemeral", "--json",
                "--sandbox", "read-only",
                "-c", f'model_reasoning_effort="{"minimal" if fast else "medium" if tier == "deep" else "low"}"']
        if os.environ.get("CODEX_MODEL"):
            args += ["-m", os.environ["CODEX_MODEL"]]
        args.append("-")
        full = (f"<instructions>\n{system}\n\nAnswer directly in your reply. Do not run commands, "
                f"read files or use tools.\n</instructions>\n\n{prompt}")
        proc = await asyncio.create_subprocess_exec(
            *args, stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE, cwd=_SANDBOX, limit=2**22,
        )
        assert proc.stdin and proc.stdout
        proc.stdin.write(full.encode())
        await proc.stdin.drain()
        proc.stdin.close()
        text, error = "", None
        try:
            async for raw in proc.stdout:
                try:
                    msg = json.loads(raw)
                except json.JSONDecodeError:
                    continue
                item = msg.get("item") or {}
                if msg.get("type") == "item.completed" and item.get("type") == "agent_message":
                    text = item.get("text") or ""
                    break
                if msg.get("type") in ("error", "turn.failed"):
                    error = (msg.get("error") or {}).get("message") or msg.get("message")
        finally:
            if proc.returncode is None:
                try:
                    proc.kill()
                except ProcessLookupError:
                    pass
            await proc.wait()
        if not text:
            raise LLMError(error or "Codex returned no answer")
        for piece in re.findall(r"\S+\s*|\s+", text):
            yield piece
            await asyncio.sleep(0.012)
