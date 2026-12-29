from pathlib import Path
from typing import Literal
from uuid import uuid4, UUID

import yaml
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from ..auth import require_session
from ..vault import Vault, RELATION_KEYS, normalize_link_name, clean_link_target
from ..index import Index
from .deps import get_index, get_vault

router = APIRouter(prefix="/api", dependencies=[Depends(require_session)])


def save(vault, index, path, content, etag=None):
    note, _ = vault.write(path, content, if_match=etag)
    stat = vault.resolve(path).stat()
    index.upsert(note, mtime=stat.st_mtime, size=stat.st_size)
    return note


def content(meta, body):
    return (
        "---\n"
        + yaml.safe_dump(meta, allow_unicode=True, sort_keys=False)
        + "---\n"
        + body
    )


def values(value):
    return value if isinstance(value, list) else [value] if value else []


@router.get("/history")
def history(index: Index = Depends(get_index)):
    return [
        dict(row)
        for row in index.conn.execute("""
        SELECT n.path,n.title,a.opened_at FROM access a JOIN notes n ON n.path=a.path
        WHERE coalesce(n.status,'') NOT IN ('future','rejected') AND coalesce(n.type,'')!='future'
        ORDER BY a.rowid DESC LIMIT 40""")
    ]


@router.get("/duplicates")
def duplicates(path: str, index: Index = Depends(get_index)):
    visible = index._visible_notes(False)
    matches = {}
    for row in index.conn.execute(
        """SELECT b.path,a.name FROM link_names a
        JOIN link_names b ON a.name=b.name WHERE a.path=? AND b.path!=a.path""",
        (path,),
    ):
        if row["path"] in visible:
            matches.setdefault(row["path"], []).append(row["name"])
    return [visible[p] | {"match": ", ".join(names)} for p, names in matches.items()]


class Edit(BaseModel):
    path: str
    etag: str
    target: str
    action: Literal["add", "remove", "preview", "merge"]
    kind: Literal["related", "prereq", "part_of", "contrast", "sources"] = "related"
    target_etag: str = ""


@router.post("/organize")
async def organize(
    data: Edit, vault: Vault = Depends(get_vault), index: Index = Depends(get_index)
):
    keep, other = vault.read(data.path), vault.read(data.target)
    visible = index._visible_notes(False)
    if keep.path == other.path or any(n.path not in visible for n in (keep, other)):
        raise HTTPException(422, "请选择两篇不同的正式笔记")
    if keep.etag != data.etag:
        raise HTTPException(412, "当前笔记已变化，请刷新")
    meta = keep.meta.copy()
    resolved = index.resolved_targets()

    def target(link):
        return resolved.get(normalize_link_name(clean_link_target(str(link))))

    if data.action in ("add", "remove"):
        links = values(meta.get(data.kind))
        links = [x for x in links if target(x) != other.path]
        if data.action == "add":
            name = next(
                (
                    s
                    for s in (other.title, Path(other.path).stem, *other.aliases)
                    if target(s) == other.path
                ),
                None,
            )
            if not name:
                raise HTTPException(409, "目标名称冲突，请先添加唯一别名")
            links.append(f"[[{name}]]")
        meta[data.kind] = links
        save(vault, index, keep.path, content(meta, keep.body), keep.etag)
        return {}
    meta["aliases"] = list(
        dict.fromkeys(
            [*keep.aliases, other.title, Path(other.path).stem, *other.aliases]
        )
    )
    meta["topic"] = list(dict.fromkeys(keep.topics + other.topics))
    for key in RELATION_KEYS:
        links = values(meta.get(key)) + values(other.meta.get(key))
        if links:
            meta[key] = list(
                dict.fromkeys(
                    x for x in links if target(x) not in (keep.path, other.path)
                )
            )
    merged = content(
        meta, keep.body.rstrip() + f"\n\n## 合并自 {other.title}\n\n" + other.body
    )
    if data.action == "preview":
        return {"content": merged, "etag": other.etag}
    if other.etag != data.target_etag:
        raise HTTPException(412, "待合并笔记已变化，请重新预览")
    token = uuid4().hex
    folder = vault.root / ".trash" / token
    folder.mkdir(parents=True)
    for name, note in [("keep", keep), ("other", other)]:
        (folder / f"{name}.md").write_bytes(note.raw)
    saved = save(vault, index, keep.path, merged, keep.etag)
    (folder / "merge.yaml").write_text(
        yaml.safe_dump([keep.path, other.path, saved.etag]), encoding="utf8"
    )
    vault.delete(other.path)
    index.delete(other.path)
    return {"undo": token}


@router.post("/undo/{token}")
async def undo(
    token: UUID, vault: Vault = Depends(get_vault), index: Index = Depends(get_index)
):
    folder = vault.root / ".trash" / token.hex
    record = folder / "merge.yaml"
    if not record.exists():
        raise HTTPException(404, "没有此合并记录")
    keep, other, etag = yaml.safe_load(record.read_text(encoding="utf8"))
    if vault.resolve(other).exists() or vault.read(keep).etag != etag:
        raise HTTPException(409, "文件已变化，无法直接撤销")
    save(vault, index, keep, (folder / "keep.md").read_text(encoding="utf8"), etag)
    save(vault, index, other, (folder / "other.md").read_text(encoding="utf8"))
    record.rename(folder / "restored.yaml")
    return {"path": other}
