"""Automatic git commits for the vault (server-side, single writer)."""

from __future__ import annotations

import asyncio
import logging
import subprocess
from datetime import datetime, timezone
from pathlib import Path

log = logging.getLogger(__name__)

GITATTRIBUTES = "* text=auto eol=lf\n"


class GitError(RuntimeError):
    pass


class GitSync:
    def __init__(
        self,
        root: Path,
        *,
        enabled: bool = True,
        interval_seconds: int = 300,
        author_name: str = "aikg",
        author_email: str = "aikg@localhost",
    ) -> None:
        self.root = Path(root)
        self.enabled = enabled
        self.interval_seconds = max(30, interval_seconds)
        self.author_name = author_name
        self.author_email = author_email
        self._task: asyncio.Task[None] | None = None
        self._stopping = asyncio.Event()
        self._lock = asyncio.Lock()

    # -- git plumbing ------------------------------------------------------

    def _git(self, *args: str, check: bool = True) -> subprocess.CompletedProcess[str]:
        # `safe.directory=*`: the container may run as a different uid than the
        # volume owner; this is a single-user vault, not a shared repository.
        command = ["git", "-c", "safe.directory=*", *args]
        return subprocess.run(
            command,
            cwd=self.root,
            capture_output=True,
            text=True,
            check=check,
            encoding="utf-8",
        )

    def ensure_repo(self) -> None:
        if not self.enabled:
            return
        if not (self.root / ".git").exists():
            self._git("init", "--initial-branch=main")
            log.info("initialized git repository at %s", self.root)

        # Only fill in missing identity so an existing user config is respected.
        if self._git("config", "--get", "user.name", check=False).returncode != 0:
            self._git("config", "user.name", self.author_name)
        if self._git("config", "--get", "user.email", check=False).returncode != 0:
            self._git("config", "user.email", self.author_email)

        attributes = self.root / ".gitattributes"
        if not attributes.exists():
            attributes.write_text(GITATTRIBUTES, encoding="utf-8")

    def commit_if_dirty(self) -> str | None:
        if not self.enabled:
            return None
        status = self._git("status", "--porcelain").stdout.strip()
        if not status:
            return None
        self._git("add", "-A")
        message = f"auto: {datetime.now(timezone.utc).isoformat(timespec='seconds')}"
        self._git("commit", "-m", message)
        head = self._git("rev-parse", "--short", "HEAD").stdout.strip()
        log.info("vault commit %s (%s files)", head, len(status.splitlines()))
        return head

    def log(self, limit: int = 10) -> list[dict[str, str]]:
        if not self.enabled or not (self.root / ".git").exists():
            return []
        result = self._git(
            "log", f"-{limit}", "--pretty=format:%h%x1f%ad%x1f%s", "--date=iso-strict",
            check=False,
        )
        if result.returncode != 0:
            return []
        commits = []
        for line in result.stdout.splitlines():
            parts = line.split("\x1f")
            if len(parts) == 3:
                commits.append({"hash": parts[0], "date": parts[1], "subject": parts[2]})
        return commits

    # -- background loop ---------------------------------------------------

    async def _run(self) -> None:
        while not self._stopping.is_set():
            try:
                async with self._lock:
                    await asyncio.to_thread(self.commit_if_dirty)
            except (GitError, subprocess.CalledProcessError):
                log.exception("vault commit failed")
            try:
                await asyncio.wait_for(
                    self._stopping.wait(), timeout=self.interval_seconds
                )
            except asyncio.TimeoutError:
                continue

    async def start(self) -> None:
        if not self.enabled or self._task is not None:
            return
        self._stopping.clear()
        self._task = asyncio.create_task(self._run(), name="git-sync")

    async def stop(self) -> None:
        self._stopping.set()
        if self._task is not None:
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
            self._task = None

    async def commit_now(self) -> str | None:
        async with self._lock:
            return await asyncio.to_thread(self.commit_if_dirty)
