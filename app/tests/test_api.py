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
        assert client.post("/api/auth/login", json={"password": "bad"}).status_code == 401
        assert client.post("/api/auth/login", json={"password": "bad"}).status_code == 401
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
