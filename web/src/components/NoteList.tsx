import { useEffect, useState } from "react";
import {
  ArrowLeft,
  ArrowUpRight,
  Bookmark,
  ChevronDown,
  History,
  Inbox as Tray,
  LogOut,
  Moon,
  NotebookPen,
  Plus,
  Search,
  Settings2,
  Sun,
  X,
  Orbit,
  FilePlus2,
  ScanSearch,
} from "lucide-react";
import {
  api,
  errorMessage,
  request,
  type NoteSummary,
  type Suggestion,
} from "../lib/api";
import { useLibrary, type Panel, type Step } from "../lib/atlas";
import { Research } from "./Research";
import Inbox from "./Inbox";

const titles = {
  library: "笔记",
  stars: "收藏",
  history: "阅读轨迹",
  route: "寻找连接",
  settings: "偏好与工具",
  capture: "随手记",
  inbox: "收件箱",
  topic: "主题骨架",
  new: "新建笔记",
  gaps: "知识缺口",
};
interface Props {
  panel: Panel;
  seed: string;
  hide: () => void;
  switchTheme: () => void;
  logout: () => void;
  refreshKey: number;
  onRoute: (steps: Step[]) => void;
}

export function Mark() {
  return (
    <svg viewBox="0 0 48 48" className="mark" fill="none" aria-hidden="true">
      <circle cx="24" cy="24" r="17" stroke="currentColor" strokeWidth=".85" />
      <path
        d="M24 1 28 20 47 24 28 28 24 47 20 28 1 24 20 20Z"
        fill="currentColor"
      />
      <path
        d="M11 11 37 37 M11 37 37 11"
        stroke="currentColor"
        strokeWidth="1.2"
      />
      <circle cx="24" cy="24" r="3" fill="var(--panel)" />
      <circle cx="37" cy="11" r="2.5" fill="currentColor" />
    </svg>
  );
}

export default function NoteList({
  panel,
  seed,
  hide,
  switchTheme,
  logout,
  refreshKey,
  onRoute,
}: Props) {
  const { items, byPath, path, open, stars, show, dark, refresh } =
    useLibrary();
  const [query, setQuery] = useState("");
  const [topic, setTopic] = useState("");
  const [matches, setMatches] = useState<NoteSummary[]>([]);
  const [msg, setMsg] = useState("");
  const [history, setHistory] = useState<
    { path: string; title: string; opened_at: string }[]
  >([]);
  const [add, setAdd] = useState(false);
  const topics = [...new Set(items.flatMap((i) => i.topic))].sort();
  const latest = items
    .filter((n) => n.last)
    .sort((a, b) => b.last! - a.last!)[0];
  const [continuations, setContinuations] = useState<Suggestion[]>([]);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    if (path || panel !== "library") {
      setExpanded(false);
      setContinuations([]);
      return;
    }
    let active = true;
    if (latest)
      api
        .recent()
        .then((result) => {
          if (active)
            setContinuations(
              result.suggestions.filter((n) => n.status !== "future"),
            );
        })
        .catch((e) => {
          if (active) setMsg(errorMessage(e));
        });
    return () => {
      active = false;
    };
  }, [path, panel, refreshKey, latest?.path]);
  const searching = query.trim() !== "";
  useEffect(() => {
    if (topic && !topics.includes(topic) && items.length) setTopic("");
  }, [items, topic]);
  useEffect(() => {
    setQuery("");
    setAdd(false);
    setMsg("");
    setMatches([]);
  }, [panel]);
  useEffect(() => {
    let active = true;
    const timer = setTimeout(
      async () => {
        try {
          if (panel === "history") {
            const list = await request<typeof history>("/api/history");
            if (active) setHistory(list);
          } else if (panel === "gaps" || searching) {
            const result =
              panel === "gaps" ? await api.gaps() : await api.search(query);
            if (active) setMatches(result.items);
          }
        } catch (e) {
          if (active) setMsg(errorMessage(e));
        }
      },
      searching ? 150 : 0,
    );
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [query, panel, refreshKey, searching, path]);
  const list = (searching || panel === "gaps" ? matches : items).filter((n) =>
    panel === "route"
      ? n.path !== path
      : panel === "stars"
        ? stars.includes(n.path)
        : panel !== "library" || !topic || n.topic.includes(topic),
  );
  async function choose(id: string) {
    if (panel !== "route") {
      open(id);
      return;
    }
    if (!path) {
      setMsg("请打开起点笔记");
      return;
    }
    try {
      const steps = await request<Step[]>(
        "/api/atlas/route?" +
          new URLSearchParams(id ? { start: path, end: id } : { start: path }),
      );
      if (steps.length) onRoute(steps);
      else
        setMsg(
          id
            ? "两篇笔记尚未连通，试试其他终点。"
            : "还没有隔着两到四条连线的笔记。",
        );
    } catch (e) {
      setMsg(errorMessage(e));
    }
  }
  const created = (id: string) => {
    setTopic("");
    show("library");
    refresh();
    open(id);
  };
  const main = panel === "library";
  return (
    <>
      <div className="brand">
        {main ? (
          <>
            <Mark />
            <b>Aika</b>
            <span className="spacer" />
            <button
              className="plus"
              title="添加"
              aria-expanded={add}
              onClick={() => setAdd(!add)}
            >
              {add ? <X /> : <Plus />}
            </button>
          </>
        ) : (
          <>
            <button title="回到目录" onClick={() => show("library")}>
              <ArrowLeft />
            </button>
            <strong>{titles[panel]}</strong>
          </>
        )}
        <button className="mobile" title="关闭目录" onClick={hide}>
          <X />
        </button>
      </div>
      {add && main && (
        <div className="actions">
          <button onClick={() => show("new")}>
            <FilePlus2 />
            新建笔记
          </button>
          <button onClick={() => show("topic")}>
            <Orbit />
            创建主题骨架
          </button>
          <button onClick={() => show("capture")}>
            <NotebookPen />
            随手记
          </button>
        </div>
      )}
      {panel === "route" && (
        <>
          <small>从「{byPath.get(path ?? "")?.title}」到…</small>
          <button className="surprise" onClick={() => choose("")}>
            <Orbit />
            发现意想不到的联系
          </button>
        </>
      )}
      {["library", "route", "stars"].includes(panel) && (
        <label className="find">
          <Search />
          <input
            className="search"
            type="search"
            placeholder={panel === "route" ? "查找终点" : "搜索笔记"}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setMsg("");
              setMatches([]);
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Enter" && list[0]) void choose(list[0].path);
              if (e.key === "Escape" && query) {
                e.preventDefault();
                setQuery("");
              }
            }}
          />
          {!query && (
            <kbd>{navigator.platform.includes("Mac") ? "⌘ K" : "Ctrl K"}</kbd>
          )}
        </label>
      )}
      {main && !searching && latest && !path && (
        <div className="resume-group">
          <div className="resume-actions">
            <button className="resume" onClick={() => open(latest.path)}>
              <small>接着上次读</small>
              <b>{latest.title}</b>
              {!continuations.length && <ArrowUpRight />}
            </button>
            {!!continuations.length && (
              <button
                title="最近读过的笔记还有哪些分支？"
                aria-expanded={expanded}
                onClick={() => setExpanded(!expanded)}
              >
                <ChevronDown />
              </button>
            )}
          </div>
          {expanded && (
            <div className="continuations">
              {continuations.map((item) => (
                <button
                  className="row"
                  key={item.path}
                  onClick={() => open(item.path)}
                >
                  <i className={"dot " + item.status} />
                  <span>
                    {item.title}
                    <small>
                      {item.from} · {item.reason.replace("当前笔记", "它")}
                    </small>
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      {main && (
        <div className="topics">
          <label>
            {topic || "全部笔记"}
            <ChevronDown />
            <select
              aria-label="按主题筛选"
              value={topic}
              onChange={(e) => setTopic(e.target.value)}
            >
              <option value="">全部笔记</option>
              {topics.map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
          </label>
          <button title="收藏" onClick={() => show("stars")}>
            <Bookmark />
          </button>
        </div>
      )}
      {msg && <small role="alert">{msg}</small>}
      <div className="scroll" key={panel + query + topic}>
        {["library", "gaps", "route", "stars"].includes(panel) &&
          (list.length ? (
            list.map((item) => (
              <button
                key={item.path}
                title={item.path}
                className={"row " + (path === item.path ? "active" : "")}
                onClick={() => choose(item.path)}
              >
                <i className={"dot " + item.status} />
                <span>
                  {item.title}
                  {item.snippet && <small>{item.snippet}</small>}
                </span>
                {stars.includes(item.path) && <Bookmark size={13} />}
              </button>
            ))
          ) : (
            <small>
              {panel === "stars"
                ? "点击笔记右上角的书签即可收藏"
                : panel === "gaps"
                  ? "未发现缺口"
                  : "没有匹配的笔记"}
            </small>
          ))}
        {panel === "settings" && (
          <div className="actions">
            <button onClick={switchTheme}>
              {dark ? <Sun /> : <Moon />}
              {dark ? "切换到日间" : "切换到夜间"}
            </button>
            <button onClick={() => show("gaps")}>
              <ScanSearch />
              知识缺口
            </button>
            <button onClick={logout}>
              <LogOut />
              退出登录
            </button>
          </div>
        )}
        {panel === "new" && (
          <CreateNote
            initial={seed}
            onCreated={created}
            onCancel={() => show("library")}
          />
        )}
        {panel === "history" &&
          (history.length ? (
            history.map((n, i) => (
              <button key={i} className="row" onClick={() => open(n.path)}>
                <History />
                <span>
                  {n.title}
                  <small>
                    {new Date(
                      n.opened_at.replace(" ", "T") + "Z",
                    ).toLocaleString()}
                  </small>
                </span>
              </button>
            ))
          ) : (
            <small>暂无阅读记录</small>
          ))}
      </div>
      <div className="forms" hidden={panel !== "topic"}>
        <Research open={created} />
      </div>
      <div className="forms" hidden={panel !== "capture" && panel !== "inbox"}>
        <Inbox
          seed={seed}
          panel={panel}
          context={path || ""}
          refreshKey={refreshKey}
          onChange={refresh}
        />
      </div>
      <footer>
        <button title="随手记" onClick={() => show("capture")}>
          <NotebookPen />
          随手记
        </button>
        <button title="收件箱" onClick={() => show("inbox")}>
          <Tray />
        </button>
        <button title="阅读轨迹" onClick={() => show("history")}>
          <History />
        </button>
        <button title="偏好与工具" onClick={() => show("settings")}>
          <Settings2 />
        </button>
      </footer>
    </>
  );
}

interface CreateProps {
  initial: string;
  onCancel: () => void;
  onCreated: (path: string) => void;
}

function CreateNote({ initial, onCancel, onCreated }: CreateProps) {
  const [title, setTitle] = useState(initial);
  const [path, setPath] = useState("notes/");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const heading = (title.trim() || "untitled").replace(/[\\/:*?"<>|]/g, "-");
    const typed = path.trim().replace(/^\/+/, "");
    const isDefaultPath =
      typed === "" || typed === "notes" || typed === "notes/";
    const finalPath = isDefaultPath
      ? `notes/${heading}.md`
      : typed.endsWith(".md")
        ? typed
        : `${typed}.md`;

    setBusy(true);
    setError(null);
    try {
      await api.saveNote(finalPath, `# ${heading}\n`);
      onCreated(finalPath);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="create-card" onSubmit={submit}>
      <label className="field">
        <span>标题</span>
        <input
          autoFocus
          value={title}
          placeholder="例如：衰减系数"
          onChange={(event) => setTitle(event.target.value)}
        />
      </label>
      <label className="field grow">
        <span>路径</span>
        <input
          value={path}
          onChange={(event) => setPath(event.target.value)}
          placeholder="notes/xxx.md"
        />
      </label>
      <button
        type="submit"
        className="primary"
        disabled={busy || !title.trim()}
      >
        {busy ? "创建中…" : "创建"}
      </button>
      <button type="button" className="ghost" onClick={onCancel}>
        取消
      </button>
      {error ? <p className="error small full">{error}</p> : null}
    </form>
  );
}
