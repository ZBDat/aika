from __future__ import annotations

from fastapi import (
    APIRouter,
    Depends,
    Header,
    HTTPException,
    Query,
    Request,
    Response,
    status,
)
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from ..auth import require_session
from ..index import Index
from ..vault import Vault, VaultError, normalize_link_name
from .deps import get_index, get_vault

router = APIRouter(
    prefix="/api/notes", tags=["notes"], dependencies=[Depends(require_session)]
)


class NoteWrite(BaseModel):
    content: str


@router.get("")
def list_notes(
    type: str | None = Query(default=None),
    status_filter: str | None = Query(default=None, alias="status"),
    topic: str | None = Query(default=None),
    include_hidden: bool = Query(
        default=False, description="Include future/rejected notes"
    ),
    limit: int = Query(default=200, ge=1, le=1000),
    offset: int = Query(default=0, ge=0),
    index: Index = Depends(get_index),
) -> dict[str, object]:
    items, total = index.list_notes(
        note_type=type,
        status=status_filter,
        topic=topic,
        limit=limit,
        offset=offset,
        include_hidden=include_hidden,
    )
    return {"items": items, "total": total, "limit": limit, "offset": offset}


@router.get("/{path:path}")
def get_note(
    path: str,
    response: Response,
    visit: bool = True,
    vault: Vault = Depends(get_vault),
    index: Index = Depends(get_index),
) -> dict[str, object]:
    note = vault.read(path)
    targets = index.resolved_targets()
    pending = {}
    for dst, kind in note.links:
        key = normalize_link_name(dst)
        if kind != "mention" or key not in targets:
            continue
        item = index.get(targets[key])
        if item and item["status"] in ("future", "rejected"):
            pending[key] = item["path"] if item["status"] == "future" else None
    backlinks = index.backlinks(note.path)
    sources = {
        targets.get(normalize_link_name(dst))
        for dst, kind in note.links
        if kind == "sources"
    }
    sources.update(link["path"] for link in backlinks if "related" in link["kinds"])
    evidence = []
    for source in sorted(filter(None, sources)):
        item = index.get(source)
        if (
            item
            and item["type"] == "source"
            and item["status"] not in ("future", "rejected")
        ):
            try:
                ref = vault.read(source)
            except VaultError:
                continue
            evidence.append(
                dict(
                    path=source,
                    title=ref.title,
                    source=ref.meta.get("source"),
                    location=ref.meta.get("location"),
                    excerpt=ref.body[:350],
                )
            )
    if (
        visit
        and note.status not in ("future", "rejected")
        and note.note_type != "future"
    ):
        index.record_access(note.path)
    response.headers["ETag"] = f'"{note.etag}"'
    return {
        "path": note.path,
        "content": note.content,
        "body": note.body,
        "meta": note.meta,
        "etag": note.etag,
        "title": note.title,
        "links": [{"dst": dst, "kind": kind} for dst, kind in note.links],
        "pending": pending,
        "backlinks": backlinks,
        "evidence": evidence,
        "unlinked_mentions": index.unlinked_mentions(note.path),
        "guidance": index.guidance(note.path),
    }


@router.put("/{path:path}")
async def write_note(
    path: str,
    request: Request,
    response: Response,
    if_match: str | None = Header(default=None, alias="If-Match"),
    vault: Vault = Depends(get_vault),
    index: Index = Depends(get_index),
) -> JSONResponse:
    content_type = request.headers.get("content-type", "")
    if "application/json" in content_type:
        try:
            payload = NoteWrite.model_validate(await request.json())
        except ValueError as exc:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_ENTITY, f"请求体无效：{exc}"
            )
        content = payload.content
    else:
        content = (await request.body()).decode("utf-8")

    if request.headers.get("if-none-match") == "*":
        if vault.resolve(path).exists():
            raise HTTPException(409, "此路径已有笔记，请换一个名称或路径")
        title = path.rsplit("/", 1)[-1][:-3]
        if normalize_link_name(title) in index.resolved_targets():
            raise HTTPException(409, "此名称已有笔记、别名或候选记录")
    note, created = vault.write(path, content, if_match=if_match)
    stat = vault.resolve(path).stat()
    index.upsert(note, mtime=stat.st_mtime, size=stat.st_size)

    return JSONResponse(
        status_code=status.HTTP_201_CREATED if created else status.HTTP_200_OK,
        headers={"ETag": f'"{note.etag}"'},
        content={
            "path": note.path,
            "etag": note.etag,
            "created": created,
            "title": note.title,
        },
    )


@router.delete("/{path:path}")
def delete_note(
    path: str,
    vault: Vault = Depends(get_vault),
    index: Index = Depends(get_index),
) -> dict[str, bool]:
    vault.delete(path)
    index.delete(path)
    return {"deleted": True}
