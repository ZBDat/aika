"""Read-only graph views: local neighbourhoods and the whole-vault overview."""

from __future__ import annotations

from fastapi import APIRouter, Depends, Query

from ..auth import require_session
from ..index import Index
from .deps import get_index

router = APIRouter(
    prefix="/api/graph", tags=["graph"], dependencies=[Depends(require_session)]
)


@router.get("")
def get_graph(
    focus: str | None = Query(default=None, description="Vault-relative note path"),
    depth: int = Query(default=2, ge=0, le=6),
    explore: bool = Query(default=False, description="Include future nodes"),
    limit: int = Query(default=300, ge=1, le=2000),
    index: Index = Depends(get_index),
) -> dict[str, object]:
    return index.graph(focus=focus, depth=depth, explore=explore, limit=limit)
