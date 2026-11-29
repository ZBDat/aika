"""Markdown files are the source of truth.

This module owns path safety, frontmatter handling, link extraction and atomic
writes. It never talks to the index: callers decide when to reindex.
"""

from __future__ import annotations

import datetime as dt
import hashlib
import os
import re
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterator

import yaml

LINK_RE = re.compile(r"\[\[([^\[\]|\n]+?)(?:\|[^\[\]\n]*)?\]\]")
FRONTMATTER_RE = re.compile(r"\A---[ \t]*\r?\n(.*?)\r?\n---[ \t]*(?:\r?\n|\Z)", re.DOTALL)
UPDATED_RE = re.compile(r"^updated:.*$", re.MULTILINE)
RELATION_KEYS = ("prereq", "part_of", "related", "contrast", "parents", "sources")
IGNORED_DIRS = {".git", ".obsidian", ".trash", "node_modules"}

DEFAULT_FRONTMATTER = {"type": "concept", "status": "stub"}


class VaultError(Exception):
    status_code = 400


class InvalidPath(VaultError):
    status_code = 400


class NoteNotFound(VaultError):
    status_code = 404


class PreconditionFailed(VaultError):
    status_code = 412


class InvalidNote(VaultError):
    status_code = 422


def compute_etag(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()


def normalize_etag(value: str | None) -> str | None:
    if not value:
        return None
    cleaned = value.strip()
    if cleaned.startswith("W/"):
        cleaned = cleaned[2:]
    return cleaned.strip('"').strip() or None


def _as_list(value: Any) -> list[str]:
    if value is None:
        return []
    if isinstance(value, str):
        return [value]
    if isinstance(value, (list, tuple, set)):
        return [str(item) for item in value if item is not None]
    return [str(value)]


def clean_link_target(raw: str) -> str:
    """`[[attenuation|衰减]]` / `[[x#y]]` -> `attenuation`."""
    text = raw.strip()
    inner = LINK_RE.search(text)
    if inner:
        text = inner.group(1)
    text = text.split("|", 1)[0].split("#", 1)[0]
    return text.strip()


def normalize_link_name(raw: str) -> str:
    """Normalize a wiki-link target so it can be matched against note names."""
    return " ".join(str(raw).split()).casefold()


def load_yaml(text: str) -> dict[str, Any]:
    try:
        loaded = yaml.safe_load(text)
    except yaml.YAMLError as exc:
        raise InvalidNote(f"frontmatter YAML 解析失败：{exc}") from exc
    if loaded is None:
        return {}
    if not isinstance(loaded, dict):
        raise InvalidNote("frontmatter 必须是 YAML 映射")
    return _coerce(loaded)


def _coerce(value: Any) -> Any:
    """YAML auto-parses dates; keep everything JSON- and text-friendly."""
    if isinstance(value, (dt.datetime, dt.date)):
        return value.isoformat()
    if isinstance(value, list):
        return [_coerce(item) for item in value]
    if isinstance(value, dict):
        return {key: _coerce(item) for key, item in value.items()}
    return value


def split_content(content: str) -> tuple[dict[str, Any], str, str | None]:
    """Return (meta, body, raw frontmatter text or None)."""
    match = FRONTMATTER_RE.match(content)
    if not match:
        return {}, content, None
    fm_text = match.group(1)
    body = content[match.end():]
    return load_yaml(fm_text), body, fm_text


def extract_links(body: str, meta: dict[str, Any]) -> list[tuple[str, str]]:
    """(dst, kind) pairs. Relation fields win over generic mentions."""
    pairs: list[tuple[str, str]] = []
    seen: set[tuple[str, str]] = set()

    def add(dst: str, kind: str) -> None:
        if dst and (dst, kind) not in seen:
            seen.add((dst, kind))
            pairs.append((dst, kind))

    for kind in RELATION_KEYS:
        for target in _as_list(meta.get(kind)):
            add(clean_link_target(target), kind)

    for match in LINK_RE.finditer(body):
        add(clean_link_target(match.group(1)), "mention")

    return pairs


def ensure_frontmatter(content: str, today: dt.date | None = None) -> str:
    """Normalize newlines, validate frontmatter and refresh `updated`.

    Existing frontmatter is patched textually instead of re-serialized so that
    formatting and key order survive round-trips (keeps git diffs small).
    """
    content = content.replace("\r\n", "\n").replace("\r", "\n")
    today = today or dt.date.today()
    stamp = today.isoformat()

    meta, body, fm_text = split_content(content)

    if fm_text is None:
        header = dict(DEFAULT_FRONTMATTER, updated=stamp)
        lines = [f"{key}: {value}" for key, value in header.items()]
        body = body.strip()
        return "---\n" + "\n".join(lines) + "\n---\n\n" + body + "\n"

    updated_text = UPDATED_RE.sub(f"updated: {stamp}", fm_text, count=1)
    if updated_text == fm_text and not UPDATED_RE.search(fm_text):
        updated_text = fm_text.rstrip("\n") + f"\nupdated: {stamp}"
    return "---\n" + updated_text.strip("\n") + "\n---\n" + body


@dataclass(frozen=True)
class Note:
    path: str
    raw: bytes
    content: str
    meta: dict[str, Any]
    body: str
    etag: str

    @property
    def title(self) -> str:
        for key in ("title", "name"):
            value = self.meta.get(key)
            if isinstance(value, str) and value.strip():
                return value.strip()
        for line in self.body.splitlines():
            stripped = line.strip()
            if stripped.startswith("# "):
                return stripped[2:].strip()
        return Path(self.path).stem

    @property
    def note_type(self) -> str | None:
        value = self.meta.get("type")
        return str(value) if value is not None else None

    @property
    def status(self) -> str | None:
        value = self.meta.get("status")
        return str(value) if value is not None else None

    @property
    def level(self) -> int | None:
        value = self.meta.get("level")
        try:
            return int(value)  # type: ignore[arg-type]
        except (TypeError, ValueError):
            return None

    @property
    def topics(self) -> list[str]:
        return [item.strip() for item in _as_list(self.meta.get("topic")) if item.strip()]

    @property
    def aliases(self) -> list[str]:
        return [item.strip() for item in _as_list(self.meta.get("aliases")) if item.strip()]

    @property
    def updated(self) -> str | None:
        value = self.meta.get("updated")
        return str(value) if value is not None else None

    @property
    def links(self) -> list[tuple[str, str]]:
        return extract_links(self.body, self.meta)

    def summary(self) -> dict[str, Any]:
        return {
            "path": self.path,
            "title": self.title,
            "type": self.note_type,
            "status": self.status,
            "level": self.level,
            "topic": self.topics,
            "aliases": self.aliases,
            "updated": self.updated,
        }


def _atomic_write(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(dir=str(path.parent), prefix=".aikg-", suffix=".tmp")
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp_name, path)
    finally:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)


class Vault:
    def __init__(self, root: Path | str) -> None:
        self.root = Path(root).expanduser().resolve()
        self.root.mkdir(parents=True, exist_ok=True)

    def init_layout(self) -> None:
        for name in ("_moc", "notes", "sources", "_inbox", "assets"):
            (self.root / name).mkdir(exist_ok=True)

    def resolve(self, rel: str) -> Path:
        raw = (rel or "").strip().replace("\\", "/")
        if not raw or "\x00" in raw:
            raise InvalidPath("笔记路径不能为空")
        if raw.startswith("/") or re.match(r"^[A-Za-z]:", raw):
            raise InvalidPath("请使用 vault 内的相对路径")
        parts = [part for part in raw.split("/") if part not in ("", ".")]
        if not parts or any(part == ".." for part in parts):
            raise InvalidPath("非法路径")
        candidate = self.root.joinpath(*parts).resolve()
        if not candidate.is_relative_to(self.root):
            raise InvalidPath("路径超出 vault")
        if candidate.suffix.lower() != ".md":
            raise InvalidPath("只允许 .md 文件")
        return candidate

    def relative(self, path: Path) -> str:
        return path.resolve().relative_to(self.root).as_posix()

    def iter_paths(self) -> Iterator[Path]:
        for path in sorted(self.root.rglob("*.md")):
            parts = path.relative_to(self.root).parts
            if any(part in IGNORED_DIRS or part.startswith(".") for part in parts[:-1]):
                continue
            if path.name.startswith("."):
                continue
            yield path

    def _parse(self, path: Path, raw: bytes) -> Note:
        try:
            content = raw.decode("utf-8")
        except UnicodeDecodeError as exc:
            raise InvalidNote(f"{self.relative(path)} 不是 UTF-8 文本") from exc
        meta, body, _ = split_content(content)
        return Note(
            path=self.relative(path),
            raw=raw,
            content=content,
            meta=meta,
            body=body,
            etag=compute_etag(raw),
        )

    def read(self, rel: str) -> Note:
        path = self.resolve(rel)
        try:
            raw = path.read_bytes()
        except FileNotFoundError as exc:
            raise NoteNotFound(f"{rel} 不存在") from exc
        return self._parse(path, raw)

    def write(self, rel: str, content: str, if_match: str | None = None) -> tuple[Note, bool]:
        """Write a note. Returns (note, created). Raises PreconditionFailed on etag clash."""
        target = self.resolve(rel)
        expected = normalize_etag(if_match)
        existed = target.exists()

        if existed:
            if expected is not None and expected != compute_etag(target.read_bytes()):
                raise PreconditionFailed("笔记已被改动，请重新加载后再保存")
        elif expected is not None:
            raise PreconditionFailed("笔记不存在")

        normalized = ensure_frontmatter(content)
        data = normalized.encode("utf-8")
        _atomic_write(target, data)
        return self._parse(target, data), not existed

    def delete(self, rel: str) -> None:
        path = self.resolve(rel)
        try:
            path.unlink()
        except FileNotFoundError as exc:
            raise NoteNotFound(f"{rel} 不存在") from exc
