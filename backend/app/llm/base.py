from __future__ import annotations

from abc import ABC, abstractmethod
from collections.abc import AsyncIterator
from typing import Literal

# fast      routing and other one-line jobs
# standard  advisors, debate, office desks, private lines
# deep      the Chief of Staff's decision memo and the Daily Brief
Tier = Literal["fast", "standard", "deep"]


class LLMError(RuntimeError):
    pass


class LLMProvider(ABC):
    name: str
    model: str

    @abstractmethod
    def stream(self, system: str, prompt: str, *, tier: Tier = "standard") -> AsyncIterator[str]:
        """Yield text deltas as the model writes them."""

    async def complete(self, system: str, prompt: str, *, tier: Tier = "standard") -> str:
        parts = [delta async for delta in self.stream(system, prompt, tier=tier)]
        return "".join(parts)

    def describe(self) -> dict:
        return {"engine": self.name, "model": self.model}
