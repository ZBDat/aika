"""SQLite sidecar index. Derived data only: delete the file and it rebuilds.

Schema follows spec §5.5 plus `mtime`/`size` on `notes` so startup can skip
files that did not change.
"""

from __future__ import annotations

import json
from .vault import LINK_RE
import sqlite3
import threading
from pathlib import Path
from typing import Any

from .vault import Note, Vault, VaultError, normalize_link_name

SCHEMA_VERSION = 3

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
    aliases TEXT NOT NULL DEFAULT '[]',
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
CREATE TABLE IF NOT EXISTS link_names (
    name TEXT NOT NULL,
    path TEXT NOT NULL,
    PRIMARY KEY (name, path)
);
CREATE INDEX IF NOT EXISTS link_names_path_idx ON link_names(path);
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

TABLES = ("notes_fts", "access", "link_names", "links", "notes", "app_meta")

FIELDS = "path, title, type, status, level, topic, aliases, updated"

MISSING_PREFIX = "missing:"
MAX_MISSING_NODES = 100

HIDDEN_STATUSES = frozenset({"future", "rejected"})

KIND_PRIORITY = {
    "part_of": 7,
    "parents": 6,
    "prereq": 5,
    "related": 4,
    "contrast": 3,
    "sources": 2,
    "mention": 1,
}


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

    def upsert(
        self, note: Note, mtime: float | None = None, size: int | None = None
    ) -> None:
        if note.path.startswith("_inbox/") and note.note_type == "capture":
            self.delete(note.path)
            return
        conn = self.conn
        with self._lock, conn:
            conn.execute("DELETE FROM notes WHERE path = ?", (note.path,))
            conn.execute(
                f"INSERT INTO notes({FIELDS}, mtime, size) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    note.path,
                    note.title,
                    note.note_type,
                    note.status,
                    note.level,
                    json.dumps(note.topics, ensure_ascii=False),
                    json.dumps(note.aliases, ensure_ascii=False),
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
            conn.execute("DELETE FROM link_names WHERE path = ?", (note.path,))
            conn.executemany(
                "INSERT OR IGNORE INTO link_names(name, path) VALUES (?, ?)",
                [(name, note.path) for name in sorted(_note_names(note))],
            )
            conn.execute("DELETE FROM notes_fts WHERE path = ?", (note.path,))
            conn.execute(
                "INSERT INTO notes_fts(path, title, body) VALUES (?, ?, ?)",
                (note.path, note.title, note.body),
            )

    def delete(self, path: str) -> None:
        conn = self.conn
        with self._lock, conn:
            conn.execute("DELETE FROM access WHERE path = ?", (path,))
            conn.execute("DELETE FROM notes WHERE path = ?", (path,))
            conn.execute("DELETE FROM links WHERE src = ?", (path,))
            conn.execute("DELETE FROM link_names WHERE path = ?", (path,))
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
            for table in ("notes_fts", "link_names", "links", "notes"):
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
        include_hidden: bool = False,
    ) -> tuple[list[dict[str, Any]], int]:
        where: list[str] = []
        args: list[Any] = []

        if not include_hidden:
            where.append(
                "COALESCE(status, '') NOT IN ('future', 'rejected')"
                " AND COALESCE(type, '') != 'future'"
            )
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

    def record_access(self, path: str) -> None:
        with self._lock, self.conn:
            self.conn.execute(
                "INSERT INTO access(path, opened_at) VALUES (?, datetime('now'))",
                (path,),
            )

    def recent_access(self, limit: int = 10) -> list[dict[str, Any]]:
        rows = self.conn.execute(
            """SELECT n.path, n.title, n.type, n.status, n.level, n.topic,
                      n.aliases, n.updated, MAX(a.opened_at) AS last_access,
                      COUNT(*) AS open_count
               FROM access a JOIN notes n ON n.path = a.path
               WHERE COALESCE(n.status, '') NOT IN ('future', 'rejected')
               AND COALESCE(n.type, '') != 'future' GROUP BY n.path ORDER BY MAX(a.rowid) DESC LIMIT ?""",
            (max(1, min(limit, 100)),),
        ).fetchall()
        return [_row(row) for row in rows]

    def find_notes(self, query, limit):
        needle = query.strip().casefold()
        if not needle:
            return []
        visible = self._visible_notes(False)
        hits = []
        for path, body in self.conn.execute("SELECT path, body FROM notes_fts"):
            if path not in visible:
                continue
            item = visible[path]
            fields = [item["title"], *item["aliases"], path, *item["topic"]]
            pos = body.casefold().find(needle)
            if any(needle in field.casefold() for field in fields):
                rank = 0
            elif pos >= 0:
                rank = 1
            else:
                continue
            hits.append(
                (
                    rank,
                    path,
                    item
                    | {
                        "snippet": body[max(0, pos - 20) : pos + 60] if pos >= 0 else ""
                    },
                )
            )
        return [item for _, _, item in sorted(hits)[:limit]]

    def unlinked_mentions(self, path: str):
        visible = self._visible_notes(False)
        if path not in visible:
            return []
        target = visible[path]
        names = [n.casefold() for n in [target["title"], *target["aliases"]] if n]
        linked = {item["path"] for item in self.backlinks(path)}
        found = []
        for src, body in self.conn.execute("SELECT path, body FROM notes_fts"):
            if src == path or src not in visible or src in linked:
                continue
            plain = LINK_RE.sub(" ", body).casefold()
            if any(name in plain for name in names):
                found.append({"path": src, "title": visible[src]["title"]})
        return found

    def guidance(self, path: str, limit: int = 5):
        visible = self._visible_notes(True)
        opened = {
            row[0] for row in self.conn.execute("SELECT DISTINCT path FROM access")
        }
        labels = {
            "prereq": "前置知识",
            "part_of": "上下位概念",
            "parents": "可展开",
            "related": "相关概念",
            "contrast": "对照概念",
            "sources": "来源",
            "mention": "正文引用",
        }
        candidates = {}
        for edge in self._raw_edges(visible):
            src, dst, kind = edge["source"], edge["target"], edge["kind"]
            if path not in (src, dst):
                continue
            other = dst if path == src else src
            if other == path or other in opened or other not in visible:
                continue
            item = visible[other]
            if item["status"] == "complete" and kind != "contrast":
                continue
            reason = labels.get(kind, kind)
            if kind == "part_of":
                reason = "回到上层概念" if src == path else "深入一个分支"
            elif src != path and kind == "prereq":
                reason = "以当前笔记为前置知识"
            elif src != path and kind in ("sources", "mention"):
                reason = "引用了当前笔记"
            priority = 8 if kind == "prereq" else KIND_PRIORITY.get(kind, 0)
            rank = (-priority, item["status"] != "stub", item["title"], other)
            if other not in candidates or rank < candidates[other][0]:
                candidates[other] = (rank, item | {"kind": kind, "reason": reason})
        return [item for _, item in sorted(candidates.values())[:limit]]

    # -- graph -------------------------------------------------------------

    def resolved_targets(self) -> dict[str, str]:
        """wiki-link name -> note path. Real notes win over future tombstones."""
        # Readers share the watcher connection and can see its uncommitted deletes.
        with self._lock:
            rows = self.conn.execute(
                """
                SELECT ln.name, ln.path, n.status, n.type
                FROM link_names ln
                JOIN notes n ON n.path = ln.path
                ORDER BY (COALESCE(n.status, '') IN ('future', 'rejected')) ASC,
                         LENGTH(ln.path) ASC,
                         ln.path ASC
                """
            ).fetchall()
        resolved: dict[str, str] = {}
        for row in rows:
            resolved.setdefault(row["name"], row["path"])
        return resolved

    def backlinks(
        self, path: str, include_hidden: bool = False
    ) -> list[dict[str, Any]]:
        """Notes that link to `path`, grouped per source with their edge kinds."""
        resolved = self.resolved_targets()
        rows = self.conn.execute(
            "SELECT src, dst, kind FROM links ORDER BY src, kind"
        ).fetchall()
        grouped: dict[str, list[str]] = {}
        for row in rows:
            if row["src"] == path:
                continue
            if resolved.get(normalize_link_name(row["dst"])) != path:
                continue
            kinds = grouped.setdefault(row["src"], [])
            if row["kind"] not in kinds:
                kinds.append(row["kind"])
        if not grouped:
            return []

        meta = {
            row["path"]: row
            for row in self.conn.execute(
                "SELECT path, title, status, type FROM notes WHERE path IN (%s)"
                % ",".join("?" for _ in grouped),
                list(grouped),
            )
        }
        if not include_hidden:
            grouped = {
                src: kinds
                for src, kinds in grouped.items()
                if not _hidden_note(meta.get(src))
            }
        if not grouped:
            return []

        return [
            {
                "path": src,
                "title": meta[src]["title"] if src in meta else src,
                "kinds": grouped[src],
            }
            for src in sorted(grouped)
        ]

    def graph(
        self,
        focus: str | None = None,
        depth: int = 2,
        explore: bool = False,
        limit: int = 300,
        pin: list[str] | None = None,
    ) -> dict[str, Any]:
        """Subgraph around `focus` (or whole vault when focus is None)."""
        max_nodes = max(1, min(int(limit), 2000))
        depth = max(0, min(int(depth), 6))
        visible = self._visible_notes(explore)
        merged_edges = self._merge_edges(self._raw_edges(visible))
        if not explore:
            merged_edges = [
                edge
                for edge in merged_edges
                if not edge["target"].startswith(MISSING_PREFIX)
            ]

        degree = {path: 0 for path in visible}
        for edge in merged_edges:
            if edge["target"].startswith(MISSING_PREFIX):
                continue
            if edge["source"] in degree:
                degree[edge["source"]] += 1
            if edge["target"] in degree:
                degree[edge["target"]] += 1

        if focus:
            focus = focus.replace("\\", "/").strip()
            if focus not in visible:
                return {
                    "focus": focus,
                    "depth": depth,
                    "explore": explore,
                    "truncated": False,
                    "total_nodes": len(visible),
                    "nodes": [],
                    "edges": [],
                }

            adjacency: dict[str, set[str]] = {}
            for edge in merged_edges:
                if edge["target"].startswith(MISSING_PREFIX):
                    continue
                adjacency.setdefault(edge["source"], set()).add(edge["target"])
                adjacency.setdefault(edge["target"], set()).add(edge["source"])

            selected: set[str] = {focus}
            frontier = [focus]
            truncated = False
            for _ in range(depth):
                next_frontier: list[str] = []
                for node in frontier:
                    for neighbor in sorted(adjacency.get(node, ())):
                        if neighbor in selected:
                            continue
                        if len(selected) >= max_nodes:
                            truncated = True
                            continue
                        selected.add(neighbor)
                        next_frontier.append(neighbor)
                frontier = next_frontier
                if not frontier or len(selected) >= max_nodes:
                    break
            order = sorted(selected, key=lambda item: (item != focus, item))
        else:
            ranked = sorted(
                visible,
                key=lambda path: (
                    -degree[path],
                    visible[path]["title"].casefold(),
                    path,
                ),
            )
            truncated = len(ranked) > max_nodes
            if truncated and pin:
                # Reserve the requested path and its immediate context in large vaults.
                required = {path for path in pin if path in visible}
                nearby = set()
                for edge in merged_edges:
                    a, b = edge["source"], edge["target"]
                    if a in required:
                        nearby.add(b)
                    if b in required:
                        nearby.add(a)
                ranked.sort(key=lambda path: (path not in required, path not in nearby))
            order = ranked[:max_nodes]
            selected = set(order)

        edges: list[dict[str, Any]] = []
        missing: dict[str, str] = {}
        for edge in merged_edges:
            if edge["source"] not in selected:
                continue
            target = edge["target"]
            is_missing = target.startswith(MISSING_PREFIX)
            if target not in selected and not is_missing:
                continue
            edges.append(
                {
                    "id": f"{edge['source']}|{target}|{edge['kind']}",
                    "source": edge["source"],
                    "target": target,
                    "kind": edge["kind"],
                    "kinds": edge["kinds"],
                }
            )
            if is_missing:
                missing[target] = edge.get("label") or target[len(MISSING_PREFIX) :]

        if len(missing) > MAX_MISSING_NODES:
            keep = dict(sorted(missing.items())[:MAX_MISSING_NODES])
            edges = [
                edge
                for edge in edges
                if not edge["target"].startswith(MISSING_PREFIX)
                or edge["target"] in keep
            ]
            missing = keep
            truncated = True

        nodes: list[dict[str, Any]] = []
        for path in order:
            note = visible[path]
            nodes.append(
                {
                    "id": path,
                    "path": path,
                    "label": note["title"],
                    "title": note["title"],
                    "type": note["type"],
                    "status": note["status"],
                    "level": note["level"],
                    "topic": note["topic"],
                    "degree": degree.get(path, 0),
                    "missing": False,
                }
            )
        for node_id, label in sorted(missing.items()):
            nodes.append(
                {
                    "id": node_id,
                    "path": None,
                    "label": label,
                    "title": label,
                    "type": None,
                    "status": None,
                    "level": None,
                    "topic": [],
                    "degree": 1,
                    "missing": True,
                }
            )

        return {
            "focus": focus,
            "depth": depth,
            "explore": explore,
            "truncated": truncated,
            "total_nodes": len(visible),
            "nodes": nodes,
            "edges": edges,
        }

    def _visible_notes(self, explore: bool) -> dict[str, dict[str, Any]]:
        hidden = {"rejected"} if explore else HIDDEN_STATUSES
        with self._lock:
            rows = self.conn.execute(f"SELECT {FIELDS} FROM notes").fetchall()
        visible: dict[str, dict[str, Any]] = {}
        for row in rows:
            item = _row(row)
            if (item.get("status") or "") in hidden:
                continue
            if (item.get("type") or "") in hidden:
                continue
            visible[item["path"]] = item
        return visible

    def _raw_edges(self, visible: dict[str, dict[str, Any]]) -> list[dict[str, Any]]:
        resolved = self.resolved_targets()
        rows = self.conn.execute(
            "SELECT src, dst, kind FROM links ORDER BY src, dst, kind"
        ).fetchall()
        edges: list[dict[str, Any]] = []
        for row in rows:
            if row["src"] not in visible:
                continue
            name = normalize_link_name(row["dst"])
            target = resolved.get(name)
            if target is None:
                edges.append(
                    {
                        "source": row["src"],
                        "target": MISSING_PREFIX + name,
                        "kind": row["kind"],
                        "label": row["dst"],
                    }
                )
                continue
            if target not in visible:
                continue
            edges.append({"source": row["src"], "target": target, "kind": row["kind"]})
        return edges

    @staticmethod
    def _merge_edges(edges: list[dict[str, Any]]) -> list[dict[str, Any]]:
        """Collapse parallel edges so a node pair gets a single line.

        Obsidian-style graphs draw one line per pair; the strongest relation
        wins (part_of > parents > prereq > related > contrast > mention) and
        the remaining kinds are kept in `kinds` for tooling.
        """
        merged: dict[tuple[str, str], dict[str, Any]] = {}
        for edge in edges:
            source, target = edge["source"], edge["target"]
            key = (source, target) if source <= target else (target, source)
            current = merged.get(key)
            if current is None:
                merged[key] = {
                    "source": source,
                    "target": target,
                    "kind": edge["kind"],
                    "kinds": {edge["kind"]},
                    "label": edge.get("label"),
                }
                continue
            current["kinds"].add(edge["kind"])
            if KIND_PRIORITY.get(edge["kind"], 0) > KIND_PRIORITY.get(
                current["kind"], 0
            ):
                current["source"] = source
                current["target"] = target
                current["kind"] = edge["kind"]
                current["label"] = edge.get("label")

        return [
            {
                "source": item["source"],
                "target": item["target"],
                "kind": item["kind"],
                "kinds": sorted(
                    item["kinds"], key=lambda kind: (-KIND_PRIORITY.get(kind, 0), kind)
                ),
                "label": item["label"],
            }
            for item in merged.values()
        ]

    def gaps(self):
        visible = self._visible_notes(False)
        connected = set()
        missing = {}
        for edge in self._raw_edges(visible):
            src, dst = edge["source"], edge["target"]
            if dst.startswith(MISSING_PREFIX):
                missing.setdefault(src, set()).add(edge["label"])
            elif src != dst:
                connected.update((src, dst))
        items = []
        for path, note in visible.items():
            reasons = []
            if path not in connected:
                reasons.append("孤立笔记")
            if note["status"] == "stub":
                reasons.append("骨架")
            if path in missing:
                reasons.append("未建链接：" + "、".join(sorted(missing[path])))
            if reasons:
                items.append(note | {"snippet": " · ".join(reasons)})
        return sorted(items, key=lambda n: n["title"])

    def stats(self) -> dict[str, int]:
        notes = self.conn.execute("SELECT COUNT(*) AS n FROM notes").fetchone()["n"]
        links = self.conn.execute("SELECT COUNT(*) AS n FROM links").fetchone()["n"]
        return {"notes": notes, "links": links}


def _statements(script: str) -> list[str]:
    return [chunk.strip() for chunk in script.split(";") if chunk.strip()]


def _note_names(note: Note) -> set[str]:
    """All names a wiki-link may use to point at this note."""
    names: set[str] = set()
    for candidate in (note.title, Path(note.path).stem, *note.aliases):
        key = normalize_link_name(candidate)
        if key:
            names.add(key)
    return names


def _hidden_note(row: sqlite3.Row | None) -> bool:
    if row is None:
        return False
    return (row["status"] or "") in HIDDEN_STATUSES or (row["type"] or "") == "future"


def _row(row: sqlite3.Row) -> dict[str, Any]:
    data = dict(row)
    for key in ("topic", "aliases"):
        if key in data:
            try:
                data[key] = json.loads(data[key] or "[]")
            except (json.JSONDecodeError, TypeError):
                data[key] = []
    return data
