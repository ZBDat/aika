from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from aikg.main import create_app

PASSWORD = "test-password"


@pytest.fixture()
def client(settings):
    app = create_app(settings)
    with TestClient(app) as test_client:
        yield test_client


def login(client: TestClient) -> None:
    response = client.post("/api/auth/login", json={"password": PASSWORD})
    assert response.status_code == 200, response.text


def test_health_is_public(client: TestClient) -> None:
    response = client.get("/api/health")
    assert response.status_code == 200
    assert response.json()["status"] == "ok"


def test_notes_require_session(client: TestClient) -> None:
    assert client.get("/api/notes").status_code == 401
    assert client.get("/api/notes/notes/a.md").status_code == 401


def test_login_rejects_wrong_password(client: TestClient) -> None:
    response = client.post("/api/auth/login", json={"password": "nope"})
    assert response.status_code == 401


def test_crud_roundtrip(client: TestClient, settings) -> None:
    login(client)
    assert client.get("/api/auth/me").json() == {"authenticated": True}

    created = client.put(
        "/api/notes/notes/attenuation.md",
        json={"content": "# 衰减\n\n一句话定义。\n"},
    )
    assert created.status_code == 201, created.text
    etag = created.json()["etag"]
    on_disk = Path(settings.vault_dir) / "notes/attenuation.md"
    assert on_disk.exists()

    fetched = client.get("/api/notes/notes/attenuation.md")
    assert fetched.status_code == 200
    assert fetched.headers["etag"] == f'"{etag}"'
    payload = fetched.json()
    assert payload["meta"]["type"] == "concept"
    assert payload["title"] == "衰减"

    listed = client.get("/api/notes", params={"status": "stub"}).json()
    assert listed["total"] == 1
    assert listed["items"][0]["path"] == "notes/attenuation.md"

    updated = client.put(
        "/api/notes/notes/attenuation.md",
        json={"content": "# 衰减\n\n更长的正文。\n"},
        headers={"If-Match": f'"{etag}"'},
    )
    assert updated.status_code == 200
    new_etag = updated.json()["etag"]
    assert new_etag != etag

    stale = client.put(
        "/api/notes/notes/attenuation.md",
        json={"content": "# 覆盖\n"},
        headers={"If-Match": f'"{etag}"'},
    )
    assert stale.status_code == 412

    removed = client.delete("/api/notes/notes/attenuation.md")
    assert removed.status_code == 200
    assert client.get("/api/notes/notes/attenuation.md").status_code == 404
    assert client.get("/api/notes").json()["total"] == 0


def test_put_accepts_plain_markdown(client: TestClient, settings) -> None:
    login(client)
    response = client.put(
        "/api/notes/notes/plain.md",
        content=b"# Plain\n",
        headers={"Content-Type": "text/markdown"},
    )
    assert response.status_code == 201
    assert (Path(settings.vault_dir) / "notes/plain.md").exists()


@pytest.mark.parametrize("path", ["%2E%2E/evil.md", "%2E%2E%2Fevil.md", "notes/a.txt"])
def test_path_traversal_and_extensions_rejected(client: TestClient, path: str) -> None:
    login(client)
    response = client.put(f"/api/notes/{path}", json={"content": "# x\n"})
    assert response.status_code in (400, 404, 422)


def test_logout_invalidates(client: TestClient) -> None:
    login(client)
    client.post("/api/auth/logout")
    assert client.get("/api/notes").status_code == 401


def test_login_throttled(settings) -> None:
    limited = settings.model_copy(update={"login_max_failures": 2})
    app = create_app(limited)
    with TestClient(app) as client:
        assert (
            client.post("/api/auth/login", json={"password": "bad"}).status_code == 401
        )
        assert (
            client.post("/api/auth/login", json={"password": "bad"}).status_code == 401
        )
        blocked = client.post("/api/auth/login", json={"password": PASSWORD})
        assert blocked.status_code == 429
        assert "retry-after" in {key.lower() for key in blocked.headers}


def test_admin_reindex_and_commit(client: TestClient) -> None:
    login(client)
    client.put("/api/notes/notes/a.md", json={"content": "# A\n"})
    result = client.post("/api/admin/reindex")
    assert result.status_code == 200
    assert result.json()["total"] == 1

    commit = client.post("/api/admin/commit")
    assert commit.status_code == 200
    assert commit.json()["committed"] is False  # git disabled in tests


def test_navigation_and_search(client):
    login(client)
    for path, text in {
        "a": "---\naliases: [吸收]\n---\n# 衰减\n\n[[B]]",
        "b": "# B\n中文全文查找",
        "c": "---\nprereq: ['[[吸收]]']\n---\n# C",
        "d": "# D\n吸收的例子",
        "e": "---\nstatus: rejected\n---\n# E\n吸收的例子",
    }.items():
        assert (
            client.put(
                f"/api/notes/notes/{path}.md", json={"content": text}
            ).status_code
            == 201
        )
    a = client.get("/api/notes/notes/a.md").json()
    assert [n["title"] for n in a["guidance"]] == ["C", "B"]
    assert [n["title"] for n in a["unlinked_mentions"]] == ["D"]
    assert a["backlinks"][0]["title"] == "C"
    client.get("/api/notes/notes/b.md")
    recent = client.get("/api/views/continue").json()
    assert recent["items"][0]["title"] == "B"
    assert [n["title"] for n in recent["suggestions"]] == ["C"]
    for q, titles in [("吸收", ["衰减", "D"]), ("全文", ["B"]), ('"(', [])]:
        hits = client.get("/api/search", params={"q": q}).json()["items"]
        assert [n["title"] for n in hits] == titles


@pytest.mark.parametrize("action", ["append", "create", "source", "discard"])
def test_inbox(client, action):
    assert client.get("/api/inbox").status_code == 401
    login(client)
    path = "notes/topic.md"
    client.put("/api/notes/" + path, json={"content": "# 主题\n[[缺失]]"})
    entry = client.post(
        "/api/inbox",
        json={"context": path, "text": "摘录正文", "source": "文献", "location": "p.9"},
    ).json()
    assert client.get("/api/inbox").json() == [entry]
    client.app.state.index.rebuild(client.app.state.vault)
    assert client.get("/api/search?q=摘录正文").json()["items"] == []
    gaps = client.get("/api/views/gaps").json()["items"]
    assert len(gaps) == 1 and "缺失" in gaps[0]["snippet"]
    payload = dict(
        path=entry["path"], etag=entry["etag"], action=action, title="记录", target=path
    )
    assert (
        client.post("/api/inbox/file", json=payload | {"etag": "old"}).status_code
        == 412
    )
    if action == "create":
        assert (
            client.post("/api/inbox/file", json=payload | {"title": "主题"}).status_code
            == 409
        )
    result = client.post("/api/inbox/file", json=payload).json()
    assert not client.get("/api/inbox").json()
    if action == "discard":
        assert result["path"] is None
        return
    note = client.get("/api/notes/" + result["path"]).json()
    assert "摘录正文" in note["body"] and "p.9" in note["body"]
    if action == "source":
        evidence = client.get("/api/notes/" + path).json()["evidence"]
        assert evidence[0]["location"] == "p.9"
    if action == "append":
        assert "缺失" in note["body"]


def test_topic_bounds_and_model_contract(client, monkeypatch):
    from aikg.api import generate

    login(client)
    data = {"topic": "光学", "depth": 1, "branching": 2}

    def blocked(*args, **kwargs):
        pytest.fail("unexpected network request")

    monkeypatch.setattr(generate, "urlopen", blocked)
    assert client.post("/api/topics/suggest", json=data).status_code == 503
    monkeypatch.setattr(
        generate, "deepseek", lambda *_: [{"name": "反射"}, {"name": "折射"}]
    )
    nodes = client.post("/api/topics/suggest", json=data).json()
    assert (
        client.post(
            "/api/topics", json=data | {"nodes": nodes, "branching": 1}
        ).status_code
        == 422
    )
    assert (
        client.post(
            "/api/topics", json=data | {"nodes": [{"name": "反射", "children": nodes}]}
        ).status_code
        == 422
    )
    assert client.get("/api/notes").json()["total"] == 0
    client.put(
        "/api/notes/notes/ref.md", json={"content": "---\naliases: [反射]\n---\n# 反光"}
    )
    result = client.post("/api/topics", json=data | {"nodes": nodes}).json()
    assert result == {"created": 2, "reused": 1, "path": "_moc/光学.md"}
    assert len(client.get("/api/graph").json()["nodes"]) == 3
    assert client.post("/api/topics", json=data | {"nodes": nodes}).status_code == 409


def test_extract_offline(client, monkeypatch):
    from aikg.api import generate

    login(client)
    note = client.put(
        "/api/notes/notes/a.md", json={"content": "# 光学\n单色光的折射"}
    ).json()
    data = dict(path=note["path"], etag=note["etag"], selection="单色光")
    client.put(
        "/api/notes/notes/x.md", json={"content": "---\nstatus: rejected\n---\n# 折射"}
    )
    monkeypatch.setattr(generate, "deepseek", lambda *_: [{}])
    assert client.post("/api/future/extract", json=data).status_code == 502
    monkeypatch.setattr(
        generate,
        "deepseek",
        lambda *_: [
            dict(name=n, reason="解释") for n in ["折射", "色散", "光学", "色散"]
        ],
    )
    items = client.post("/api/future/extract", json=data).json()
    assert len(items) == 1
    candidate = client.get("/api/notes/" + items[0]["path"]).json()
    assert candidate["meta"]["span"] == "单色光"
    assert candidate["meta"]["status"] == "future"
    assert client.post("/api/future/extract", json=data).json() == []


def test_merge_undo_and_graph(client):
    login(client)
    a = client.put("/api/notes/a.md", json={"content": "# A"}).json()
    client.put("/api/notes/b.md", json={"content": "---\naliases: [A]\n---\n# B\n记录"})
    assert client.get("/api/duplicates?path=a.md").json()[0]["path"] == "b.md"

    def edit(action, **kw):
        return client.post(
            "/api/organize",
            json=dict(path="a.md", target="b.md", etag=a["etag"], action=action, **kw),
        )

    assert edit("add").status_code == 200
    a = client.get("/api/notes/a.md").json()
    assert a["meta"]["related"] == ["[[B]]"]
    preview = edit("preview").json()
    assert "记录" in preview["content"]
    assert edit("merge", target_etag="stale").status_code == 412
    merged = edit("merge", target_etag=preview["etag"]).json()
    assert client.get("/api/notes").json()["total"] == 1
    assert client.post("/api/undo/" + merged["undo"]).status_code == 200
    assert client.get("/api/notes").json()["total"] == 2
    client.get("/api/notes/a.md?visit=false")
    client.get("/api/notes/a.md")
    client.get("/api/notes/a.md")
    assert len(client.get("/api/history").json()) == 3
    nodes = client.get("/api/graph?focus=a.md&depth=1").json()["nodes"]
    assert len(nodes) == 2 and nodes[0]["heat"] == "hot"


def test_topic_cross_level_reuse(client):
    login(client)
    nodes = [
        {"name": "甲", "children": [{"name": "乙"}]},
        {"name": "乙", "children": [{"name": "甲"}]},
    ]
    result = client.post("/api/topics", json={"topic": "示例", "nodes": nodes})
    assert result.status_code == 422
    assert client.get("/api/notes").json()["total"] == 0


def test_atlas_filters_and_paths(client):
    assert client.get("/api/atlas").status_code == 401
    login(client)
    for path, content in {
        "a": "---\naliases: [甲]\n---\n# A\n看 [[B|乙]] 与 [[断链]]",
        "b": "# B\n[[C]]",
        "c": "# C\n[[D]]",
        "d": "# D",
        "hidden": "---\nstatus: rejected\n---\n# X\n[[A]] [[D]]",
        "idea": "---\nstatus: future\n---\n# Y\n[[A]] [[D]]",
        "z": "# Z",
    }.items():
        assert client.put(f"/api/notes/{path}.md", json={"content": content}).is_success
    response = client.get("/api/atlas").json()
    assert not response["ai"]
    assert len(response["items"]) == 5
    assert response["links"]["甲"] == "a.md"
    assert "x" not in response["links"] and "y" not in response["links"]
    assert response["items"][0]["excerpt"] == "看 乙 与 断链"

    def route(start, **params):
        return client.get("/api/atlas/route", params={"start": start, **params})

    steps = route("d.md", end="a.md").json()
    assert [s["title"] for s in steps] == ["D", "C", "B", "A"]
    assert steps[1]["via"] == "被提及于"
    assert route("a.md", end="z.md").json() == []
    assert route("a.md", end="hidden.md").status_code == 404
    assert route("a.md").json()[-1]["path"] == "d.md"
    assert client.get("/api/history").json() == []
    client.get("/api/notes/d.md")
    assert route("a.md").json()[-1]["path"] == "c.md"
    for name in ("a", "甲"):
        assert (
            client.put(
                f"/api/notes/{name}.md",
                headers={"If-None-Match": "*"},
                json={"content": "# overwrite"},
            ).status_code
            == 409
        )
    assert client.get("/api/notes/a.md").json()["title"] == "A"


def test_optional_example(client):
    assert client.post("/api/atlas/example").status_code == 401
    login(client)
    assert client.get("/api/atlas").json()["items"] == []
    root = client.post("/api/atlas/example").json()["path"]
    assert len(client.get("/api/atlas").json()["items"]) == 9
    graph = client.get("/api/graph?explore=true").json()
    assert len(graph["nodes"]) == 11
    assert not any(node["missing"] for node in graph["nodes"])
    arc = client.get("/api/notes/notes/rainbow-3.md").json()
    assert arc["pending"]["完整的圆虹"] == "notes/rainbow-idea-0.md"
    assert client.get("/api/atlas/route", params={"start": root}).json()
    assert client.post("/api/atlas/example").status_code == 409


def test_future_workflow(client):
    login(client)
    parent = client.put("/api/notes/notes/root.md", json={"content": "# 起点"}).json()

    def change(note, action):
        return client.post(
            "/api/future",
            json={
                "path": note["path"],
                "etag": note["etag"],
                "action": action,
                "name": "候选",
            },
        )

    candidate = change(parent, "create").json()
    assert (
        client.get("/api/guidance/notes/root.md").json()["items"][0]["title"] == "候选"
    )
    rejected = change(candidate, "reject").json()
    assert change(parent, "create").status_code == 409
    assert change(candidate, "materialize").status_code == 412
    assert not client.get("/api/search?q=候选").json()["items"]
    restored = change(rejected, "restore").json()
    stub = change(restored, "materialize").json()
    assert change(stub, "outline").status_code == 200
    note = client.get("/api/notes/" + stub["path"]).json()
    assert note["meta"]["status"] == "outline"
    assert note["meta"]["part_of"] == ["[[起点]]"]
    assert "核心要点" in note["body"]
