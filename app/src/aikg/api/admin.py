from __future__ import annotations

from fastapi import APIRouter, Depends

from ..auth import require_session
from ..git_sync import GitSync
from ..index import Index
from ..vault import Vault
from .deps import get_git, get_index, get_vault

router = APIRouter(
    prefix="/api/admin", tags=["admin"], dependencies=[Depends(require_session)]
)


@router.post("/reindex")
def reindex(vault: Vault = Depends(get_vault), index: Index = Depends(get_index)) -> dict[str, object]:
    stats = index.rebuild(vault)
    return {"rebuilt": True, **stats}


@router.post("/sync")
def sync(vault: Vault = Depends(get_vault), index: Index = Depends(get_index)) -> dict[str, object]:
    return index.sync(vault)


@router.post("/commit")
async def commit(git: GitSync = Depends(get_git)) -> dict[str, object]:
    head = await git.commit_now()
    return {"committed": head is not None, "head": head}


@router.get("/git/log")
def git_log(limit: int = 20, git: GitSync = Depends(get_git)) -> dict[str, object]:
    return {"commits": git.log(limit=limit)}
