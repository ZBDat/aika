from __future__ import annotations

import time
from concurrent.futures import ThreadPoolExecutor, wait
from threading import Event

from aikg.index import SCHEMA_VERSION, Index
from aikg.vault import Vault


def build(index: Index, vault: Vault) -> dict[str, int]:
    stats = index.sync(vault)
    return stats


def test_link_resolution_waits_for_watcher_reindex(tmp_path) -> None:
    vault = Vault(tmp_path / "vault")
    vault.init_layout()
    note, _ = vault.write("b.md", "# B")
    index = Index(tmp_path / "index.sqlite").open()
    started = Event()

    def resolve():
        started.set()
        return index.resolved_targets()

    try:
        index.upsert(note)
        with ThreadPoolExecutor(max_workers=1) as pool:
            # Pause the writer between the DELETE and INSERT in upsert.
            with index._lock, index.conn:
                index.conn.execute("DELETE FROM link_names WHERE path = 'b.md'")
                targets = pool.submit(resolve)
                assert started.wait(timeout=5)
                done, _ = wait([targets], timeout=0.1)
                assert not done
                index.conn.execute("INSERT INTO link_names(name, path) VALUES ('b', 'b.md')")
            assert targets.result(timeout=5)["b"] == "b.md"
    finally:
        index.close()


def test_sync_filters_and_links(tmp_path) -> None:
    vault = Vault(tmp_path / "vault")
    vault.init_layout()
    vault.write(
        "notes/attenuation.md",
        "---\ntype: concept\nstatus: outline\ntopic: [xray-inspection]\n---\n\n"
        "# 衰减\n\n见 [[scatter]]。\n",
    )
    vault.write("notes/scatter.md", "---\ntype: concept\nstatus: stub\n---\n\n# 散射\n")

    index = Index(tmp_path / "index.sqlite").open()
    try:
        stats = build(index, vault)
        assert stats == {"upserted": 2, "deleted": 0, "total": 2}

        items, total = index.list_notes()
        assert total == 2
        assert {item["title"] for item in items} == {"衰减", "散射"}

        outlines, total = index.list_notes(status="outline")
        assert total == 1
        assert outlines[0]["path"] == "notes/attenuation.md"
        assert outlines[0]["topic"] == ["xray-inspection"]

        by_topic, total = index.list_notes(topic="xray-inspection")
        assert total == 1

        links = index.conn.execute("SELECT src, dst, kind FROM links").fetchall()
        assert ("notes/attenuation.md", "scatter", "mention") in {
            tuple(row) for row in links
        }

        hits = index.search("衰减")
        assert any(hit["path"] == "notes/attenuation.md" for hit in hits)
    finally:
        index.close()


def test_sync_is_incremental_and_tracks_deletes(tmp_path) -> None:
    vault = Vault(tmp_path / "vault")
    vault.init_layout()
    vault.write("notes/a.md", "# A\n")
    vault.write("notes/b.md", "# B\n")

    index = Index(tmp_path / "index.sqlite").open()
    try:
        assert build(index, vault)["upserted"] == 2
        assert build(index, vault)["upserted"] == 0

        path = vault.root / "notes/a.md"
        path.write_text(path.read_text("utf-8") + "\n补充。\n", encoding="utf-8")
        stats = build(index, vault)
        assert stats["upserted"] == 1

        (vault.root / "notes/b.md").unlink()
        stats = build(index, vault)
        assert stats["deleted"] == 1
        assert stats["total"] == 1
        assert index.get("notes/b.md") is None
    finally:
        index.close()


def test_schema_version_mismatch_wipes(tmp_path) -> None:
    vault = Vault(tmp_path / "vault")
    vault.init_layout()
    vault.write("notes/a.md", "# A\n")

    db = tmp_path / "index.sqlite"
    index = Index(db).open()
    index.sync(vault)
    index.conn.execute("UPDATE app_meta SET value = '0' WHERE key = 'schema_version'")
    index.conn.commit()
    index.close()

    reopened = Index(db).open()
    try:
        assert reopened.stats()["notes"] == 0
        stats = reopened.sync(vault)
        assert stats["upserted"] == 1
        assert (
            reopened.conn.execute(
                "SELECT value FROM app_meta WHERE key = 'schema_version'"
            ).fetchone()["value"]
            == str(SCHEMA_VERSION)
        )
    finally:
        reopened.close()


def test_rebuild_keeps_notes(tmp_path) -> None:
    vault = Vault(tmp_path / "vault")
    vault.init_layout()
    vault.write("notes/a.md", "# A\n")
    vault.write("notes/b.md", "# B\n")

    index = Index(tmp_path / "index.sqlite").open()
    try:
        index.rebuild(vault)
        assert index.stats()["notes"] == 2
        stats = index.rebuild(vault)
        assert stats["upserted"] == 2
        assert index.stats()["notes"] == 2
    finally:
        index.close()


def test_deleted_index_rebuilds_from_files(tmp_path) -> None:
    vault = Vault(tmp_path / "vault")
    vault.init_layout()
    vault.write("notes/a.md", "# A\n")

    db = tmp_path / "index.sqlite"
    index = Index(db).open()
    index.sync(vault)
    index.close()
    time.sleep(0.05)

    assert db.exists()
    db.unlink()
    for suffix in ("-wal", "-shm"):
        leftover = db.with_name(db.name + suffix)
        if leftover.exists():
            leftover.unlink()

    fresh = Index(db).open()
    try:
        assert fresh.sync(vault)["upserted"] == 1
        assert fresh.stats()["notes"] == 1
    finally:
        fresh.close()
