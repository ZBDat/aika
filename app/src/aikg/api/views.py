import re
from typing import Literal

import yaml
from ..vault import split_content
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel

from ..auth import require_session
from ..index import Index
from ..vault import Vault, normalize_link_name
from .deps import get_index, get_vault

views_router = APIRouter(prefix="/api", dependencies=[Depends(require_session)])


@views_router.get("/views/gaps")
def gaps(index: Index = Depends(get_index)):
    return {"items": index.gaps()}


@views_router.get("/views/continue")
def recent(index: Index = Depends(get_index)):
    items = index.recent_access(5)
    suggestions = {}
    for item in items:
        for candidate in index.guidance(item["path"]):
            suggestions.setdefault(
                candidate["path"], candidate | {"from": item["title"]}
            )
    return {"items": items, "suggestions": list(suggestions.values())[:5]}


@views_router.get("/guidance/{path:path}")
def guidance(path: str, index: Index = Depends(get_index)):
    return {"items": index.guidance(path)}


@views_router.get("/search")
def search(
    q: str = Query(min_length=1),
    limit: int = Query(ge=1, le=500, default=200),
    index: Index = Depends(get_index),
):
    return {"items": index.find_notes(q, limit)}


class Change(BaseModel):
    action: Literal[
        "create", "reject", "restore", "materialize", "stub", "outline", "complete"
    ]
    path: str
    etag: str
    name: str = ""
    reason: str = ""


@views_router.post("/future")
async def change(
    data: Change, vault: Vault = Depends(get_vault), index: Index = Depends(get_index)
):
    note = vault.read(data.path)
    if note.etag != data.etag:
        raise HTTPException(412, "笔记已更新，请刷新")
    path, meta, body, etag = note.path, note.meta.copy(), note.body, note.etag
    action = data.action
    if action == "create":
        name = data.name.strip()
        if (
            not name
            or re.search(r'[/\\:*?"<>|#\[\]\n\r]', name)
            or name.startswith(".")
        ):
            raise HTTPException(422, "请输入有效的概念名")
        if note.status in ("future", "rejected"):
            raise HTTPException(409, "请选择正式笔记")
        if normalize_link_name(name) in index.resolved_targets():
            raise HTTPException(409, "概念、别名或拒绝记录已存在")
        path = f"notes/{name}.md"
        if vault.resolve(path).exists():
            raise HTTPException(409, "文件已存在")
        meta = dict(
            type="future",
            status="future",
            name=name,
            reason=data.reason,
            parents=[f"[[{note.title}]]"],
            topic=note.topics,
            origin="manual",
        )
        body, etag = "", None
    elif action == "restore" and note.status == "rejected":
        meta["status"] = "future"
    elif action == "reject" and note.status == "future":
        meta["status"] = "rejected"
    elif action == "materialize" and note.status == "future":
        meta.update(type="concept", status="stub", title=note.title)
        meta["part_of"] = meta.pop("parents", meta.get("part_of", []))
        body = body or f"# {note.title}\n\n## 一句话定义\n\n## 核心要点\n\n## 例子\n"
    elif action in ("stub", "outline", "complete") and note.status not in (
        "future",
        "rejected",
    ):
        meta["status"] = action
    else:
        raise HTTPException(409, "当前状态不支持此操作")
    content = (
        "---\n"
        + yaml.safe_dump(meta, allow_unicode=True, sort_keys=False)
        + "---\n"
        + body
    )
    # Preserve comments and formatting on status-only changes.
    if action not in ("create", "materialize"):
        _, _, header = split_content(note.content)
        if header is not None:
            updated, count = re.subn(
                r"""(?m)^(status:[ \t]*)(?:['"]?[\w-]+['"]?)([ \t]*(?:#.*)?)$""",
                lambda match: match[1] + meta["status"] + match[2],
                header,
                count=1,
            )
            if count:
                content = "---\n" + updated + "\n---\n" + body
    saved, _ = vault.write(path, content, if_match=etag)
    stat = vault.resolve(path).stat()
    index.upsert(saved, mtime=stat.st_mtime, size=stat.st_size)
    return {"path": saved.path, "etag": saved.etag}
