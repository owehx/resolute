from __future__ import annotations

from abc import ABC, abstractmethod
from collections.abc import AsyncIterator


class LLMError(RuntimeError):
    pass


class LLMProvider(ABC):
    name: str
    model: str

    @abstractmethod
    def stream(self, system: str, prompt: str, *, fast: bool = False) -> AsyncIterator[str]:
        """Yield text deltas as the model writes them."""

    async def complete(self, system: str, prompt: str, *, fast: bool = False) -> str:
        parts = [delta async for delta in self.stream(system, prompt, fast=fast)]
        return "".join(parts)
