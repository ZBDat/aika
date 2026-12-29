import json
import re
from typing import Annotated
from urllib.request import Request, urlopen

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, ValidationError, StringConstraints
from starlette.concurrency import run_in_threadpool

from ..auth import require_session
from ..config import Settings
from ..index import Index
from ..vault import Vault, normalize_link_name
from .deps import get_index, get_settings, get_vault
from .organize import content, save

router = APIRouter(prefix="/api", dependencies=[Depends(require_session)])
Name = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=75)
]


class Branch(BaseModel):
    name: Name
    children: list["Branch"] = Field(default_factory=list)


class Topic(BaseModel):
    topic: Name
    scope: str = ""
    depth: int = Field(default=2, ge=1, le=5)
    branching: int = Field(default=5, ge=1, le=10)
    nodes: list[Branch] = Field(default_factory=list)


class Selection(BaseModel):
    path: str
    etag: str
    selection: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=6000)
    ]


class Suggestion(BaseModel):
    name: Name
    reason: str


def deepseek(settings, instruction, data):
    if not settings.llm_enabled or not settings.deepseek_api_key:
        raise HTTPException(503, "DeepSeek 未启用，请配置服务端密钥和 LLM_ENABLED")
    payload = {
        "model": settings.deepseek_model,
        "response_format": {"type": "json_object"},
        "messages": [
            {"role": "system", "content": "只返回 JSON。" + instruction},
            {"role": "user", "content": json.dumps(data, ensure_ascii=False)},
        ],
    }
    request = Request(
        "https://api.deepseek.com/chat/completions",
        json.dumps(payload).encode(),
        headers={
            "Authorization": "Bearer " + settings.deepseek_api_key,
            "Content-Type": "application/json",
        },
    )
    try:
        with urlopen(request, timeout=60) as response:
            return json.loads(json.load(response)["choices"][0]["message"]["content"])[
                "nodes"
            ]
    except (OSError, ValueError, TypeError, KeyError, IndexError) as exc:
        raise HTTPException(502, "DeepSeek 请求失败或输出格式无效") from exc


def check(name):
    if name.startswith(".") or re.search(r'[/\\:*?"<>|#\[\]\x00-\x1f]', name):
        raise HTTPException(422, "无效节点名：" + name)


@router.post("/topics/suggest")
def suggest(data: Topic, settings: Settings = Depends(get_settings)):
    raw = deepseek(
        settings,
        '按 depth 层、每层每父节点最多 branching 个子节点生成概念树，返回 {"nodes":[{"name":"概念","children":[]}]}，不要重复根节点。',
        data.model_dump(exclude={"nodes"}),
    )
    try:
        result = Topic.model_validate(data.model_dump() | {"nodes": raw})
    except ValidationError:
        raise HTTPException(502, "模型返回的概念树无效")
    return result.nodes


@router.post("/topics")
async def create_topic(
    data: Topic,
    settings: Settings = Depends(get_settings),
    vault: Vault = Depends(get_vault),
    index: Index = Depends(get_index),
):
    known = index.resolved_targets()
    plan = {}
    reused = []

    def visit(node, level, ancestors):
        if level > data.depth or len(node.children) > data.branching:
            raise HTTPException(422, "大纲超出层数或分支上限")
        check(node.name)
        key = normalize_link_name(node.name)
        path = known.get(key)
        if path and not level:
            raise HTTPException(409, "主题名称已存在")
        if path in ancestors:
            raise HTTPException(422, "大纲中存在循环")
        if path and path not in plan:
            existing = index.get(path)
            if (
                existing["status"] in ("future", "rejected")
                or existing["type"] == "future"
            ):
                raise HTTPException(409, "已存在候选或拒绝记录：" + node.name)
            if node.children:
                raise HTTPException(409, "复用已有笔记时请将其作为叶子：" + node.name)
            reused.append(path)
            return node.name
        if not path:
            path = ("_moc/" if not level else "notes/") + node.name + ".md"
            if vault.resolve(path).exists():
                raise HTTPException(409, "路径已存在：" + path)
            if len(plan) >= settings.max_generation_nodes:
                raise HTTPException(422, "超出生成节点总数限制")
            known[key] = path
            plan[path] = (node.name, level, [])
        title, original_level, children = plan[path]
        if original_level != level:
            raise HTTPException(422, "同一概念不能跨层重复：" + title)
        for child in node.children:
            name = visit(child, level + 1, ancestors | {path})
            if name not in children:
                children.append(name)
            if len(children) > data.branching:
                raise HTTPException(422, "去重后分支过多")
        return title

    visit(Branch(name=data.topic, children=data.nodes), 0, set())
    if not data.nodes:
        raise HTTPException(422, "请先添加子节点")
    for path, (title, level, children) in plan.items():
        meta = dict(
            type="concept" if level else "moc",
            title=title,
            level=level,
            status="stub",
            topic=[data.topic],
        )
        parents = [
            f"[[{parent}]]" for parent, _, names in plan.values() if title in names
        ]
        if parents:
            meta["part_of"] = parents
        body = (
            f"# {title}\n\n"
            + (data.scope if not level else "## 一句话定义\n\n## 核心要点")
            + "\n\n"
        )
        save(
            vault,
            index,
            path,
            content(meta, body + "".join(f"- [[{n}]]\n" for n in children)),
        )
    return {"path": next(iter(plan)), "created": len(plan), "reused": len(set(reused))}


@router.post("/future/extract")
async def extract(
    data: Selection,
    settings: Settings = Depends(get_settings),
    vault: Vault = Depends(get_vault),
    index: Index = Depends(get_index),
):
    note = vault.read(data.path)
    if note.path not in index._visible_notes(False) or data.selection not in note.body:
        raise HTTPException(422, "请划选正式笔记中的正文")
    if note.etag != data.etag:
        raise HTTPException(412, "请刷新笔记")
    raw = await run_in_threadpool(
        deepseek,
        settings,
        '提取最多五个值得展开的概念，返回 {"nodes":[{"name":"名称","reason":"原因"}]}',
        {"title": note.title, "selection": data.selection},
    )
    if vault.read(note.path).etag != note.etag:
        raise HTTPException(412, "笔记已变化，请重新划选")
    try:
        if not isinstance(raw, list):
            raise ValueError
        items = [Suggestion.model_validate(x) for x in raw[:5]]
    except ValueError:
        raise HTTPException(502, "模型返回的候选无效")
    known = index.resolved_targets()
    created = []
    for item in items:
        check(item.name)
    for item in items:
        path = f"notes/{item.name}.md"
        key = normalize_link_name(item.name)
        if key in known or vault.resolve(path).exists():
            continue
        meta = dict(
            type="future",
            status="future",
            name=item.name,
            reason=item.reason,
            span=data.selection,
            origin="selection",
            topic=note.topics,
            parents=[f"[[{note.title}]]"],
        )
        saved = save(vault, index, path, content(meta, ""))
        known[key] = path
        created.append({"path": path, "etag": saved.etag})
    return created
