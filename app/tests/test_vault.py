from __future__ import annotations

import datetime as dt

import pytest

from aikg.vault import (
    InvalidNote,
    InvalidPath,
    NoteNotFound,
    PreconditionFailed,
    Vault,
    clean_link_target,
    ensure_frontmatter,
    extract_links,
    split_content,
)


def test_resolve_rejects_escape(vault: Vault) -> None:
    for bad in ("../evil.md", "/etc/passwd.md", "notes/../../x.md", "notes/a.txt", ""):
        with pytest.raises(InvalidPath):
            vault.resolve(bad)


def test_write_creates_frontmatter_and_reads_back(vault: Vault) -> None:
    note, created = vault.write("notes/attenuation.md", "# 衰减\n\n一句话定义。\n")
    assert created
    assert note.path == "notes/attenuation.md"
    assert note.title == "衰减"
    assert note.meta["type"] == "concept"
    assert note.meta["status"] == "stub"
    assert note.meta["updated"] == dt.date.today().isoformat()

    raw = (vault.root / "notes/attenuation.md").read_text("utf-8")
    assert raw.startswith("---\n")
    assert "type: concept" in raw
    assert "\r" not in raw

    again = vault.read("notes/attenuation.md")
    assert again.etag == note.etag


def test_write_updates_timestamp_only(vault: Vault) -> None:
    source = """---
type: concept
status: outline
level: 2
prereq: ["[[beam]]"]
updated: 2020-01-01
---

# 衰减
"""
    note, _ = vault.write("notes/attenuation.md", source)
    assert note.meta["updated"] == dt.date.today().isoformat()

    raw = (vault.root / "notes/attenuation.md").read_text("utf-8")
    # formatting of untouched keys survives (no re-serialization)
    assert 'prereq: ["[[beam]]"]' in raw
    assert "status: outline" in raw
    assert "updated: 2020-01-01" not in raw
    assert raw.count("updated:") == 1


def test_etag_conflict(vault: Vault) -> None:
    note, _ = vault.write("notes/a.md", "# A\n")
    other, _ = vault.write("notes/a.md", "# A\n\nmore\n")
    with pytest.raises(PreconditionFailed):
        vault.write("notes/a.md", "# A\n", if_match=note.etag)
    # matching etag is accepted
    vault.write("notes/a.md", "# A\n\nmore\n", if_match=other.etag)


def test_write_new_with_etag_fails(vault: Vault) -> None:
    with pytest.raises(PreconditionFailed):
        vault.write("notes/missing.md", "# new\n", if_match="deadbeef")


def test_read_missing(vault: Vault) -> None:
    with pytest.raises(NoteNotFound):
        vault.read("notes/nope.md")


def test_invalid_yaml_rejected(vault: Vault) -> None:
    with pytest.raises(InvalidNote):
        vault.write("notes/bad.md", "---\ntype: [unclosed\n---\n\nbody\n")


def test_crlf_normalized(vault: Vault) -> None:
    vault.write("notes/crlf.md", "---\r\ntype: concept\r\n---\r\n\r\n# x\r\n")
    raw = (vault.root / "notes/crlf.md").read_bytes()
    assert b"\r" not in raw


def test_extract_links() -> None:
    meta = {
        "prereq": ["[[attenuation]]"],
        "part_of": "[[ct-reconstruction]]",
        "related": ["beam-hardening"],
    }
    body = "见 [[scatter]] 与 [[scatter|散射]]，还有 [[x#anchor]]。"
    pairs = extract_links(body, meta)
    assert ("attenuation", "prereq") in pairs
    assert ("ct-reconstruction", "part_of") in pairs
    assert ("beam-hardening", "related") in pairs
    assert ("scatter", "mention") in pairs
    assert ("x", "mention") in pairs
    assert len([p for p in pairs if p[0] == "scatter"]) == 1


def test_clean_target() -> None:
    assert clean_link_target("[[a|b]]") == "a"
    assert clean_link_target(" [[a#b]] ") == "a"
    assert clean_link_target("plain") == "plain"


def test_ensure_frontmatter_is_idempotent() -> None:
    once = ensure_frontmatter("# hi\n", dt.date(2026, 1, 2))
    twice = ensure_frontmatter(once, dt.date(2026, 1, 2))
    assert once == twice
    meta, body, fm = split_content(once)
    assert fm is not None
    assert meta["updated"] == "2026-01-02"
    assert body.strip() == "# hi"


def test_iter_paths_skips_git(vault: Vault) -> None:
    vault.write("notes/a.md", "# A\n")
    (vault.root / ".git").mkdir(exist_ok=True)
    (vault.root / ".git" / "junk.md").write_text("# junk\n", "utf-8")
    (vault.root / "_moc").mkdir(exist_ok=True)
    (vault.root / "_moc" / "topic.md").write_text("# MOC\n", "utf-8")
    paths = {vault.relative(path) for path in vault.iter_paths()}
    assert paths == {"notes/a.md", "_moc/topic.md"}


@pytest.fixture()
def vault(tmp_path) -> Vault:
    instance = Vault(tmp_path / "vault")
    instance.init_layout()
    return instance
