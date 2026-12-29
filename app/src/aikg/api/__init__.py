from . import admin, auth, events, notes
from fastapi import APIRouter, Depends, Query
from ..auth import require_session
from ..index import Index
from .deps import get_index

views_router = APIRouter(prefix="/api/views", tags=["views"], dependencies=[Depends(require_session)])

@views_router.get("/continue")
def continue_reading(limit: int = Query(default=10, ge=1, le=100), index: Index = Depends(get_index)) -> dict[str, object]:
    return {"items": index.recent_access(limit)}

@views_router.get("/guidance/{path:path}")
def guidance(path: str, limit: int = Query(default=5, ge=1, le=20), index: Index = Depends(get_index)) -> dict[str, object]:
    return {"items": index.guidance(path, limit)}

@views_router.get("/search")
def search(q: str = Query(min_length=1), limit: int = Query(default=50, ge=1, le=200), index: Index = Depends(get_index)) -> dict[str, object]:
    return {"items": index.search(q, limit)}

__all__ = ["admin", "auth", "events", "notes", "views_router"]

__all__ = ["admin", "auth", "events", "notes"]
