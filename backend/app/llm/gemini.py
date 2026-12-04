"""Gemini through the Generative Language REST API (server-sent events).

Set LLM_PROVIDER=gemini and GEMINI_API_KEY to switch the whole council over.
"""

from __future__ import annotations

import json
from collections.abc import AsyncIterator

import httpx

from ..config import settings
from .base import LLMError, LLMProvider, Tier

_URL = "https://generativelanguage.googleapis.com/v1beta/models/{model}:streamGenerateContent"


class GeminiProvider(LLMProvider):
    name = "gemini"

    def __init__(self) -> None:
        if not settings.gemini_key:
            raise LLMError("LLM_PROVIDER=gemini needs GEMINI_API_KEY")
        self.model = settings.gemini_model

    async def stream(self, system: str, prompt: str, *, tier: Tier = "standard") -> AsyncIterator[str]:
        body = {
            "systemInstruction": {"parts": [{"text": system}]},
            "contents": [{"role": "user", "parts": [{"text": prompt}]}],
            "generationConfig": {"temperature": 0.6},
        }
        params = {"alt": "sse", "key": settings.gemini_key}
        async with httpx.AsyncClient(timeout=120) as client:
            async with client.stream("POST", _URL.format(model=self.model), params=params,
                                     json=body) as resp:
                if resp.status_code != 200:
                    raise LLMError(f"Gemini {resp.status_code}: {(await resp.aread())[:300]!r}")
                async for line in resp.aiter_lines():
                    if not line.startswith("data:"):
                        continue
                    chunk = json.loads(line[5:])
                    for cand in chunk.get("candidates", []):
                        for part in cand.get("content", {}).get("parts", []):
                            if part.get("text"):
                                yield part["text"]
