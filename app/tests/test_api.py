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
