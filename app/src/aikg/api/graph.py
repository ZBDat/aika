"""Read-only graph views: local neighbourhoods and the whole-vault overview."""

from __future__ import annotations

from fastapi import APIRouter, Depends, Query

from ..auth import require_session
from ..config import Settings
from ..index import Index
from .deps import get_index, get_settings

router = APIRouter(
    prefix="/api/graph", tags=["graph"], dependencies=[Depends(require_session)]
)


@router.get("")
def get_graph(
    focus: str | None = Query(default=None, description="Vault-relative note path"),
    depth: int = Query(default=2, ge=0, le=6),
    explore: bool = Query(default=False, description="Include future nodes"),
    limit: int = Query(default=300, ge=1, le=2000),
    pin: list[str] | None = Query(default=None),
    index: Index = Depends(get_index),
    settings: Settings = Depends(get_settings),
) -> dict[str, object]:
    graph = index.graph(focus=focus, depth=depth, explore=explore, limit=limit, pin=pin)
    heat = dict(
        index.conn.execute(
            """
        SELECT path, CASE WHEN max(opened_at) < datetime('now', ?) THEN 'old'
        WHEN sum(opened_at >= datetime('now','-7 days')) >= 3 THEN 'hot' ELSE '' END
        FROM access GROUP BY path""",
            (f"-{settings.fade_after_days} days",),
        )
    )
    for node in graph["nodes"]:
        node["heat"] = heat.get(node["path"], "")
    return graph
