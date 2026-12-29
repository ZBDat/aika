from datetime import datetime, timezone
import re
from typing import Literal
from uuid import uuid4

import yaml
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from ..auth import require_session
from ..index import Index
from ..vault import Vault, normalize_link_name
from .deps import get_index, get_vault

router = APIRouter(prefix="/api/inbox", dependencies=[Depends(require_session)])


class Capture(BaseModel):
    text: str
    context: str = ""
    source: str = ""
    location: str = ""


class Filing(BaseModel):
    action: Literal["create", "append", "source", "discard"]
    path: str
    etag: str
    title: str = ""
    target: str = ""


def markdown(meta, text):
    return (
        "---\n"
        + yaml.safe_dump(meta, allow_unicode=True, sort_keys=False)
        + "---\n"
        + text
    )


def item(note):
    return dict(
        path=note.path,
        etag=note.etag,
        text=note.body,
        **{
            key: note.meta.get(key, "")
            for key in ("context", "source", "location", "created")
        },
    )


@router.get("")
def inbox(vault: Vault = Depends(get_vault)):
    entries = []
    for path in (vault.root / "_inbox").glob("*.md"):
        note = vault.read(vault.relative(path))
        if note.note_type == "capture":
            entries.append(item(note))
    return sorted(entries, key=lambda entry: entry["created"], reverse=True)


@router.post("")
async def capture(data: Capture, vault: Vault = Depends(get_vault)):
    if not data.text.strip():
        raise HTTPException(422, "请输入摘录或想法")
    context = vault.read(data.context).path if data.context else ""
    meta = dict(
        type="capture",
        context=context,
        created=datetime.now(timezone.utc).isoformat(),
        source=data.source.strip(),
        location=data.location.strip(),
    )
    note, _ = vault.write(f"_inbox/{uuid4().hex}.md", markdown(meta, data.text))
    return item(note)


@router.post("/file")
async def file_capture(
    data: Filing, vault: Vault = Depends(get_vault), index: Index = Depends(get_index)
):
    entry = vault.read(data.path)
    if not entry.path.startswith("_inbox/") or entry.note_type != "capture":
        raise HTTPException(422, "请选择收件箱摘录")
    if entry.etag != data.etag:
        raise HTTPException(412, "摘录已修改，请刷新")
    if data.action == "discard":
        vault.delete(entry.path)
        return {"path": None}

    info = item(entry)
    parts = [entry.body]
    for key, label in [
        ("source", "来源"),
        ("location", "位置"),
        ("context", "摘录时所在笔记"),
    ]:
        if info[key]:
            parts.append(f"{label}：{info[key]}")
    excerpt = "\n\n".join(parts)
    if data.action == "append":
        target = vault.read(data.target)
        if (
            target.path.startswith("_inbox/")
            or target.status in ("future", "rejected")
            or target.note_type == "future"
        ):
            raise HTTPException(422, "请选择正式笔记")
        content = target.content + "\n\n## 摘录\n\n" + excerpt + "\n"
        saved, _ = vault.write(target.path, content, if_match=target.etag)
    else:
        title = data.title.strip()
        if (
            not title
            or title.startswith(".")
            or re.search(r'[/\\:*?"<>|#\[\]\n\r]', title)
        ):
            raise HTTPException(422, "请输入有效标题")
        source = data.action == "source"
        folder = "sources" if source else "notes"
        path = f"{folder}/{title}.md"
        if (
            normalize_link_name(title) in index.resolved_targets()
            or vault.resolve(path).exists()
        ):
            raise HTTPException(409, "标题或别名已存在，可选择并入已有笔记")
        meta = dict(
            title=title,
            type="source" if source else "concept",
            status="stub",
            source=info["source"],
            location=info["location"],
            context=info["context"],
        )
        context = index.get(info["context"])
        if context and context["status"] not in ("future", "rejected"):
            meta["related"] = ["[[" + context["title"] + "]]"]
            meta["topic"] = context["topic"]
        saved, _ = vault.write(path, markdown(meta, f"# {title}\n\n{excerpt}\n"))
    stat = vault.resolve(saved.path).stat()
    index.upsert(saved, mtime=stat.st_mtime, size=stat.st_size)
    vault.delete(entry.path)
    return {"path": saved.path}
