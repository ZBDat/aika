"""Read-only navigation, without registering visits."""

import random
import re
from collections import defaultdict, deque

from fastapi import APIRouter, Depends, HTTPException

from ..auth import require_session
from ..config import Settings
from ..example import IDEAS, PAGES
from ..index import Index
from ..vault import LINK_RE, Vault
from .deps import get_index, get_settings, get_vault
from .organize import content, save

router = APIRouter(prefix="/api/atlas", dependencies=[Depends(require_session)])

RELATIONS = {
    "part_of": ("属于", "包含"),
    "prereq": ("依赖", "是其基础"),
    "related": ("关联", "关联"),
    "mention": ("提及", "被提及于"),
    "sources": ("引自", "被引用于"),
    "contrast": ("对照", "对照"),
    "parents": ("源自", "可展开"),
}


def excerpt(body):
    plain = re.sub(r"(?m)^#{1,6}[ \t]+.*$", "", body)
    plain = LINK_RE.sub(lambda m: m.group(0)[2:-2].split("|")[-1], plain)
    return " ".join(plain.translate(str.maketrans("", "", "*\x60>")).split())[:104]


@router.get("")
def atlas(
    index: Index = Depends(get_index), settings: Settings = Depends(get_settings)
):
    notes = index._visible_notes(False)
    for path, body in index.conn.execute(
        "SELECT path,substr(body,1,1200) FROM notes_fts"
    ):
        if path in notes:
            notes[path]["excerpt"] = excerpt(body)
    for path, last, count in index.conn.execute(
        "SELECT path,max(rowid),count(*) FROM access GROUP BY path"
    ):
        if path in notes:
            notes[path].update(last=last, visits=count)
    return {
        "items": sorted(notes.values(), key=lambda item: item["title"].casefold()),
        "links": {
            name: path
            for name, path in index.resolved_targets().items()
            if path in notes
        },
        "ai": bool(settings.llm_enabled and settings.deepseek_api_key),
    }


@router.get("/route")
def route(start: str, end: str | None = None, index: Index = Depends(get_index)):
    notes = index._visible_notes(False)
    if start not in notes or (end is not None and end not in notes):
        raise HTTPException(404, "起点或终点已不在笔记库中")
    edges = defaultdict(list)
    for edge in index._merge_edges(index._raw_edges(notes)):
        a, b = edge["source"], edge["target"]
        if b not in notes or a == b:
            continue
        forward, reverse = RELATIONS[edge["kind"]]
        edges[a].append((b, forward))
        edges[b].append((a, reverse))
    previous = {start: ("", "")}
    distance = {start: 0}
    queue = deque([start])
    while queue and end not in previous:
        current = queue.popleft()
        if end is None and distance[current] >= 4:
            continue
        for neighbor, label in edges[current]:
            if neighbor not in previous:
                previous[neighbor] = (current, label)
                distance[neighbor] = distance[current] + 1
                queue.append(neighbor)
    if end is None:
        # Offer an unseen, multi-hop connection. Prefer bridges to a different topic.
        seen = {
            row[0] for row in index.conn.execute("SELECT DISTINCT path FROM access")
        }
        origins = set(notes[start]["topic"])

        def rank(path):
            topics = set(notes[path]["topic"])
            crosses = bool(topics - origins) and bool(origins)
            return (
                path not in seen,
                crosses,
                notes[path]["status"] != "stub",
                -abs(distance[path] - 3),
            )

        choices = [p for p in previous if distance[p] >= 2]
        if not choices:
            return []
        best = max(map(rank, choices))
        end = random.choice([p for p in choices if rank(p) == best])
    if end not in previous:
        return []
    steps = []
    while end:
        parent, via = previous[end]
        steps.append({"path": end, "title": notes[end]["title"], "via": via})
        end = parent
    return steps[::-1]


@router.post("/example")
async def example(vault: Vault = Depends(get_vault), index: Index = Depends(get_index)):
    if next(vault.iter_paths(), None) is not None:
        raise HTTPException(409, "示例仅可在空笔记库中创建")
    plan = {}
    for i, (title, body) in enumerate(PAGES):
        folder = "notes" if i else "_moc"
        meta = dict(
            title=title,
            type="concept" if i else "moc",
            topic=["彩虹"],
            status="outline" if i else "complete",
        )
        plan[f"{folder}/rainbow-{i}.md"] = content(meta, body + "\n")
    for i, (title, parent, reason) in enumerate(IDEAS):
        meta = dict(
            name=title,
            type="future",
            status="future",
            topic=["彩虹"],
            parents=[f"[[{parent}]]"],
            reason=reason,
        )
        plan[f"notes/rainbow-idea-{i}.md"] = content(meta, "")
    for path, text in plan.items():
        save(vault, index, path, text)
    return {"path": next(iter(plan))}
