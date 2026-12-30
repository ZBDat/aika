from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from aikg.index import Index
from aikg.main import create_app
from aikg.vault import Vault

PASSWORD = "test-password"


@pytest.fixture()
def graph(tmp_path):
    vault = Vault(tmp_path / "vault")
    vault.init_layout()
    vault.write(
        "_moc/xray.md",
        """---
type: moc
status: complete
aliases: [xray]
---
# X 射线检测

[[衰减系数]] · [[成像]] · [[CT 重建]]
""",
    )
    vault.write(
        "notes/attenuation.md",
        """---
type: concept
status: outline
aliases: ["衰减"]
prereq: ["[[beam]]"]
related: ["[[scatter]]"]
---
# 衰减系数

见 [[ct-reconstruction]]。
""",
    )
    vault.write(
        "notes/ct-reconstruction.md",
        """---
type: method
status: stub
part_of: ["[[xray]]"]
---
# CT 重建

""",
    )
    vault.write(
        "notes/scatter.md",
        """---
type: concept
status: stub
---
# 散射

[[beam-hardening]]
""",
    )
    vault.write(
        "notes/beam.md", "---\ntype: concept\nstatus: complete\n---\n\n# 射束\n"
    )
    vault.write("notes/imaging.md", "---\ntype: concept\nstatus: stub\n---\n\n# 成像\n")
    vault.write(
        "notes/future-hardening.md",
        """---
type: future
status: future
name: 射束硬化
parents: ["[[衰减]]"]
origin: agent
---
""",
    )
    vault.write(
        "notes/rejected-idea.md",
        """---
type: future
status: rejected
name: 被拒概念
parents: ["[[衰减]]"]
---
""",
    )

    index = Index(tmp_path / "index.sqlite").open()
    index.sync(vault)
    try:
        yield vault, index
    finally:
        index.close()


def note_paths(result: dict) -> set[str]:
    return {node["path"] for node in result["nodes"] if not node["missing"]}


def test_link_names_resolve_title_stem_and_alias(graph) -> None:
    _, index = graph
    resolved = index.resolved_targets()
    assert resolved["衰减系数"] == "notes/attenuation.md"
    assert resolved["衰减"] == "notes/attenuation.md"
    assert resolved["attenuation"] == "notes/attenuation.md"
    assert resolved["xray"] == "_moc/xray.md"

    items, total = index.list_notes()
    aliases = {item["path"]: item["aliases"] for item in items}
    assert aliases["notes/attenuation.md"] == ["衰减"]
    assert total == 6
    all_items, all_total = index.list_notes(include_hidden=True)
    assert all_total == 8
    assert any(item["status"] == "future" for item in all_items)


def test_backlinks_group_by_source(graph) -> None:
    _, index = graph
    links = index.backlinks("notes/attenuation.md")
    by_path = {item["path"]: item["kinds"] for item in links}
    assert by_path == {"_moc/xray.md": ["mention"]}

    full = {
        item["path"]: item["kinds"]
        for item in index.backlinks("notes/attenuation.md", include_hidden=True)
    }
    assert full["notes/future-hardening.md"] == ["parents"]
    assert full["notes/rejected-idea.md"] == ["parents"]

    assert [item["path"] for item in index.backlinks("notes/beam.md")] == [
        "notes/attenuation.md"
    ]


def test_local_graph_respects_depth(graph) -> None:
    _, index = graph
    one_hop = index.graph(focus="notes/attenuation.md", depth=1)
    assert note_paths(one_hop) == {
        "notes/attenuation.md",
        "notes/ct-reconstruction.md",
        "notes/scatter.md",
        "notes/beam.md",
        "_moc/xray.md",
    }
    assert one_hop["nodes"][0]["path"] == "notes/attenuation.md"

    two_hops = index.graph(focus="notes/attenuation.md", depth=2)
    assert note_paths(two_hops) == note_paths(one_hop) | {"notes/imaging.md"}

    focus_only = index.graph(focus="notes/attenuation.md", depth=0)
    assert note_paths(focus_only) == {"notes/attenuation.md"}


def test_missing_links_only_in_explore_mode(graph) -> None:
    _, index = graph
    default = index.graph(focus="notes/scatter.md", depth=1)
    assert not any(node["missing"] for node in default["nodes"])
    assert not any(edge["target"].startswith("missing:") for edge in default["edges"])

    result = index.graph(focus="notes/scatter.md", depth=1, explore=True)
    missing = {node["id"]: node for node in result["nodes"] if node["missing"]}
    assert "missing:beam-hardening" in missing
    assert missing["missing:beam-hardening"]["path"] is None
    assert missing["missing:beam-hardening"]["label"] == "beam-hardening"
    assert any(edge["target"] == "missing:beam-hardening" for edge in result["edges"])


def test_future_nodes_only_in_explore_mode(graph) -> None:
    _, index = graph
    default = index.graph(focus="notes/attenuation.md", depth=1)
    assert "notes/future-hardening.md" not in note_paths(default)
    assert "notes/rejected-idea.md" not in note_paths(default)

    explored = index.graph(focus="notes/attenuation.md", depth=1, explore=True)
    assert "notes/future-hardening.md" in note_paths(explored)
    assert "notes/rejected-idea.md" not in note_paths(explored)
    kinds = {
        (edge["source"], edge["target"], edge["kind"]) for edge in explored["edges"]
    }
    assert ("notes/future-hardening.md", "notes/attenuation.md", "parents") in kinds


def test_global_graph_skips_hidden_nodes(graph) -> None:
    _, index = graph
    result = index.graph(depth=0)
    assert result["focus"] is None
    assert note_paths(result) == {
        "_moc/xray.md",
        "notes/attenuation.md",
        "notes/ct-reconstruction.md",
        "notes/scatter.md",
        "notes/beam.md",
        "notes/imaging.md",
    }
    assert result["total_nodes"] == 6


def test_node_limit_truncates(graph) -> None:
    _, index = graph
    result = index.graph(focus="notes/attenuation.md", depth=2, limit=1)
    assert result["truncated"] is True
    assert note_paths(result) == {"notes/attenuation.md"}


def test_pins_respect_budget_and_visibility(graph):
    _, index = graph
    pinned = index.graph(limit=1, pin=["notes/scatter.md"])
    assert pinned["truncated"] and note_paths(pinned) == {"notes/scatter.md"}
    hidden = list(note_paths(index.graph(explore=True)) - note_paths(index.graph()))
    assert hidden
    assert note_paths(index.graph(limit=2, pin=hidden)) == note_paths(
        index.graph(limit=2)
    )


def test_parallel_edges_merge_to_one(graph) -> None:
    _, index = graph
    result = index.graph(focus="notes/ct-reconstruction.md", depth=1)
    pairs = [frozenset((edge["source"], edge["target"])) for edge in result["edges"]]
    assert len(pairs) == len(set(pairs))

    edge = next(
        edge
        for edge in result["edges"]
        if frozenset((edge["source"], edge["target"]))
        == frozenset({"_moc/xray.md", "notes/ct-reconstruction.md"})
    )
    assert edge["kind"] == "part_of"
    assert set(edge["kinds"]) == {"part_of", "mention"}

    focused = next(
        node for node in result["nodes"] if node["path"] == "notes/ct-reconstruction.md"
    )
    assert focused["degree"] >= 2


def test_graph_api_and_backlinks(settings) -> None:
    app = create_app(settings)
    with TestClient(app) as client:
        assert client.get("/api/graph").status_code == 401

        assert (
            client.post("/api/auth/login", json={"password": PASSWORD}).status_code
            == 200
        )

        client.put(
            "/api/notes/notes/a.md",
            json={"content": "---\ntype: concept\n---\n\n[[b]]\n"},
        )
        client.put("/api/notes/notes/b.md", json={"content": "# B\n"})

        graph_response = client.get(
            "/api/graph", params={"focus": "notes/a.md", "depth": 1}
        )
        assert graph_response.status_code == 200
        payload = graph_response.json()
        assert note_paths(payload) == {"notes/a.md", "notes/b.md"}
        assert payload["edges"][0]["kind"] == "mention"

        note = client.get("/api/notes/notes/b.md").json()
        assert note["backlinks"] == [
            {"path": "notes/a.md", "title": "a", "kinds": ["mention"]}
        ]

        client.put(
            "/api/notes/notes/future.md",
            json={
                "content": "---\ntype: future\nstatus: future\nname: 未来概念\n---\n"
            },
        )
        listed = client.get("/api/notes").json()
        assert listed["total"] == 2
        assert all(item["path"] != "notes/future.md" for item in listed["items"])

        with_hidden = client.get("/api/notes", params={"include_hidden": "true"}).json()
        assert with_hidden["total"] == 3
        assert any(item["path"] == "notes/future.md" for item in with_hidden["items"])

        default_graph = client.get("/api/graph").json()
        assert not any(node["missing"] for node in default_graph["nodes"])
