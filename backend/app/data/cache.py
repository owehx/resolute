"""A tiny async TTL cache: one in-flight fetch per key, stale value served if a
refresh fails, so a flaky government endpoint never blanks the dashboard."""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Awaitable, Callable
from typing import Any

log = logging.getLogger("resolute.cache")

_values: dict[str, tuple[float, Any]] = {}
_locks: dict[str, asyncio.Lock] = {}


async def cached(key: str, ttl: float, loader: Callable[[], Awaitable[Any]], fallback: Any = None) -> Any:
    hit = _values.get(key)
    if hit and time.monotonic() - hit[0] < ttl:
        return hit[1]
    lock = _locks.setdefault(key, asyncio.Lock())
    async with lock:
        hit = _values.get(key)
        if hit and time.monotonic() - hit[0] < ttl:
            return hit[1]
        try:
            value = await loader()
        except Exception as exc:  # noqa: BLE001 — any source failure degrades, never crashes
            log.warning("source %s failed: %s", key, exc)
            return hit[1] if hit else fallback
        _values[key] = (time.monotonic(), value)
        return value
