"""SQLite sidecar index. Derived data only: delete the file and it rebuilds.

Schema follows spec §5.5 plus `mtime`/`size` on `notes` so startup can skip
files that did not change.
"""

from __future__ import annotations

import json
import sqlite3
import threading
from pathlib import Path
from typing import Any

from .vault import Note, Vault, VaultError

SCHEMA_VERSION = 1

SCHEMA = """
CREATE TABLE IF NOT EXISTS app_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS notes (
    path TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    type TEXT,
    status TEXT,
    level INTEGER,
    topic TEXT,
    updated TEXT,
    mtime REAL NOT NULL DEFAULT 0,
    size INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS notes_type_idx ON notes(type);
CREATE INDEX IF NOT EXISTS notes_status_idx ON notes(status);
CREATE TABLE IF NOT EXISTS links (
    src TEXT NOT NULL,
    dst TEXT NOT NULL,
    kind TEXT NOT NULL,
    PRIMARY KEY (src, dst, kind)
);
CREATE INDEX IF NOT EXISTS links_dst_idx ON links(dst);
CREATE TABLE IF NOT EXISTS access (
    path TEXT NOT NULL,
    opened_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS access_path_idx ON access(path, opened_at);
CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(
    path UNINDEXED,
    title,
    body,
    tokenize='unicode61'
);
"""

TABLES = ("notes_fts", "access", "links", "notes", "app_meta")

FIELDS = "path, title, type, status, level, topic, updated"


class Index:
    def __init__(self, path: Path | str) -> None:
        self.path = Path(path)
        self._conn: sqlite3.Connection | None = None
        self._lock = threading.RLock()

    # -- lifecycle ---------------------------------------------------------

    @property
    def conn(self) -> sqlite3.Connection:
        if self._conn is None:
            raise RuntimeError("索引尚未打开")
        return self._conn

    def open(self) -> "Index":
        self.path.parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(self.path, check_same_thread=False, timeout=10)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA synchronous=NORMAL")
        conn.execute("PRAGMA busy_timeout=5000")
        self._conn = conn
        self._ensure_schema()
        return self

    def close(self) -> None:
        with self._lock:
            if self._conn is not None:
                self._conn.close()
                self._conn = None

    def _ensure_schema(self) -> None:
        conn = self.conn
        with self._lock, conn:
            for statement in _statements(SCHEMA):
                conn.execute(statement)

        with self._lock:
            row = conn.execute(
                "SELECT value FROM app_meta WHERE key = 'schema_version'"
            ).fetchone()

        if row is None:
            with self._lock, conn:
                conn.execute(
                    "INSERT OR REPLACE INTO app_meta(key, value) VALUES ('schema_version', ?)",
                    (str(SCHEMA_VERSION),),
                )
            return

        if row["value"] != str(SCHEMA_VERSION):
            with self._lock, conn:
                for table in TABLES:
                    conn.execute(f"DROP TABLE IF EXISTS {table}")
                for statement in _statements(SCHEMA):
                    conn.execute(statement)
                conn.execute(
                    "INSERT OR REPLACE INTO app_meta(key, value) VALUES ('schema_version', ?)",
                    (str(SCHEMA_VERSION),),
                )

    # -- writes ------------------------------------------------------------

    def upsert(self, note: Note, mtime: float | None = None, size: int | None = None) -> None:
        conn = self.conn
        with self._lock, conn:
            conn.execute("DELETE FROM notes WHERE path = ?", (note.path,))
            conn.execute(
                f"INSERT INTO notes({FIELDS}, mtime, size) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    note.path,
                    note.title,
                    note.note_type,
                    note.status,
                    note.level,
                    json.dumps(note.topics, ensure_ascii=False),
                    note.updated,
                    float(mtime or 0.0),
                    int(size or 0),
                ),
            )
            conn.execute("DELETE FROM links WHERE src = ?", (note.path,))
            conn.executemany(
                "INSERT OR IGNORE INTO links(src, dst, kind) VALUES (?, ?, ?)",
                [(note.path, dst, kind) for dst, kind in note.links],
            )
            conn.execute("DELETE FROM notes_fts WHERE path = ?", (note.path,))
            conn.execute(
                "INSERT INTO notes_fts(path, title, body) VALUES (?, ?, ?)",
                (note.path, note.title, note.body),
            )

    def delete(self, path: str) -> None:
        conn = self.conn
        with self._lock, conn:
            conn.execute("DELETE FROM notes WHERE path = ?", (path,))
            conn.execute("DELETE FROM links WHERE src = ?", (path,))
            conn.execute("DELETE FROM notes_fts WHERE path = ?", (path,))

    def sync(self, vault: Vault) -> dict[str, int]:
        """Reconcile the index with the vault. Cheap when nothing changed."""
        with self._lock:
            known = {
                row["path"]: (row["mtime"], row["size"])
                for row in self.conn.execute("SELECT path, mtime, size FROM notes")
            }

        upserted = 0
        seen: set[str] = set()

        for path in vault.iter_paths():
            try:
                rel = vault.relative(path)
                stat = path.stat()
            except (OSError, ValueError):
                continue
            seen.add(rel)
            if known.get(rel) == (stat.st_mtime, stat.st_size):
                continue
            try:
                note = vault.read(rel)
            except VaultError:
                continue
            self.upsert(note, mtime=stat.st_mtime, size=stat.st_size)
            upserted += 1

        deleted = 0
        for rel in set(known) - seen:
            self.delete(rel)
            deleted += 1

        return {"upserted": upserted, "deleted": deleted, "total": len(seen)}

    def rebuild(self, vault: Vault) -> dict[str, int]:
        conn = self.conn
        with self._lock, conn:
            for table in ("notes_fts", "access", "links", "notes"):
                conn.execute(f"DELETE FROM {table}")
        return self.sync(vault)

    # -- reads -------------------------------------------------------------

    def get(self, path: str) -> dict[str, Any] | None:
        row = self.conn.execute(
            f"SELECT {FIELDS} FROM notes WHERE path = ?", (path,)
        ).fetchone()
        return _row(row) if row else None

    def list_notes(
        self,
        note_type: str | None = None,
        status: str | None = None,
        topic: str | None = None,
        limit: int = 200,
        offset: int = 0,
    ) -> tuple[list[dict[str, Any]], int]:
        where: list[str] = []
        args: list[Any] = []

        if note_type:
            where.append("type = ?")
            args.append(note_type)
        if status:
            where.append("status = ?")
            args.append(status)
        if topic:
            where.append(
                "EXISTS (SELECT 1 FROM json_each(notes.topic) WHERE json_each.value = ?)"
            )
            args.append(topic)

        clause = f" WHERE {' AND '.join(where)}" if where else ""
        total = self.conn.execute(
            f"SELECT COUNT(*) AS n FROM notes{clause}", args
        ).fetchone()["n"]
        rows = self.conn.execute(
            f"SELECT {FIELDS} FROM notes{clause}"
            " ORDER BY (updated IS NULL), updated DESC, title COLLATE NOCASE ASC"
            " LIMIT ? OFFSET ?",
            (*args, max(1, min(limit, 1000)), max(0, offset)),
        ).fetchall()

        items = [_row(row) for row in rows]
        for item in items:
            item.pop("mtime", None)
        return items, total

    def search(self, query: str, limit: int = 50) -> list[dict[str, Any]]:
        columns = ", ".join(f"n.{field.strip()}" for field in FIELDS.split(","))
        rows = self.conn.execute(
            f"""
            SELECT {columns}
            FROM notes_fts
            JOIN notes n ON n.path = notes_fts.path
            WHERE notes_fts MATCH ?
            ORDER BY rank
            LIMIT ?
            """,
            (query, max(1, min(limit, 200))),
        ).fetchall()
        return [_row(row) for row in rows]

    def stats(self) -> dict[str, int]:
        notes = self.conn.execute("SELECT COUNT(*) AS n FROM notes").fetchone()["n"]
        links = self.conn.execute("SELECT COUNT(*) AS n FROM links").fetchone()["n"]
        return {"notes": notes, "links": links}


def _statements(script: str) -> list[str]:
    return [chunk.strip() for chunk in script.split(";") if chunk.strip()]


def _row(row: sqlite3.Row) -> dict[str, Any]:
    data = dict(row)
    if "topic" in data:
        try:
            data["topic"] = json.loads(data["topic"] or "[]")
        except json.JSONDecodeError:
            data["topic"] = []
    return data
