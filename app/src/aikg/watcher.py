"""Watch the vault and keep the index plus connected browsers in sync."""

from __future__ import annotations

import asyncio
import logging
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from watchfiles import Change, DefaultFilter, awatch

from .index import Index
from .vault import Vault, VaultError

log = logging.getLogger(__name__)


class EventBus:
    """Fan out vault events to websocket subscribers."""

    def __init__(self) -> None:
        self._queues: set[asyncio.Queue[dict[str, Any]]] = set()

    def subscribe(self) -> asyncio.Queue[dict[str, Any]]:
        queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue(maxsize=100)
        self._queues.add(queue)
        return queue

    def unsubscribe(self, queue: asyncio.Queue[dict[str, Any]]) -> None:
        self._queues.discard(queue)

    async def publish(self, message: dict[str, Any]) -> None:
        for queue in list(self._queues):
            try:
                queue.put_nowait(message)
            except asyncio.QueueFull:
                # Slow consumer: drop the oldest event rather than block writers.
                try:
                    queue.get_nowait()
                    queue.put_nowait(message)
                except (asyncio.QueueEmpty, asyncio.QueueFull):
                    pass


class VaultWatcher:
    def __init__(
        self,
        vault: Vault,
        index: Index,
        bus: EventBus,
        *,
        force_polling: bool = True,
        debounce_ms: int = 300,
    ) -> None:
        self.vault = vault
        self.index = index
        self.bus = bus
        self.force_polling = force_polling
        self.debounce_ms = max(50, debounce_ms)
        self._filter = DefaultFilter(ignore_dirs=[".git", "node_modules", ".obsidian", ".trash"])
        self._task: asyncio.Task[None] | None = None
        self._stopping = asyncio.Event()

    def _wanted(self, change: Change, path: str) -> bool:
        return path.endswith(".md") and self._filter(change, path)

    async def run(self) -> None:
        log.info("watching vault at %s (polling=%s)", self.vault.root, self.force_polling)
        try:
            async for changes in awatch(
                self.vault.root,
                watch_filter=self._wanted,
                force_polling=self.force_polling,
                debounce=self.debounce_ms,
                step=max(50, min(1000, self.debounce_ms)),
                stop_event=self._stopping,
                recursive=True,
            ):
                try:
                    await self._handle(changes)
                except Exception:  # keep watching even if one batch fails
                    log.exception("failed to apply vault changes")
        except asyncio.CancelledError:  # pragma: no cover - shutdown path
            raise
        except Exception:  # pragma: no cover - never kill the server
            log.exception("watcher crashed")

    def _index_note(self, rel: str) -> None:
        note = self.vault.read(rel)
        stat = self.vault.resolve(rel).stat()
        self.index.upsert(note, mtime=stat.st_mtime, size=stat.st_size)

    async def _handle(self, changes: set[tuple[Change, str]]) -> None:
        touched: list[dict[str, Any]] = []
        for change, raw_path in changes:
            path = Path(raw_path)
            try:
                rel = self.vault.relative(path)
            except ValueError:
                continue
            if path.exists():
                try:
                    await asyncio.to_thread(self._index_note, rel)
                    touched.append({"path": rel, "change": "modified"})
                except (VaultError, OSError):
                    log.warning("skipping unreadable note %s", rel)
            else:
                await asyncio.to_thread(self.index.delete, rel)
                touched.append({"path": rel, "change": "deleted"})

        if touched:
            await self.bus.publish(
                {
                    "type": "vault.changed",
                    "changes": touched,
                    "at": datetime.now(timezone.utc).isoformat(),
                }
            )

    async def start(self) -> None:
        if self._task is None:
            self._stopping.clear()
            self._task = asyncio.create_task(self.run(), name="vault-watcher")

    async def stop(self) -> None:
        self._stopping.set()
        if self._task is not None:
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
            self._task = None
