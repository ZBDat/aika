import { lazy, Suspense, useRef, useLayoutEffect } from "react";
import {
  ArrowLeft,
  ArrowUpRight,
  Bookmark,
  BookOpen,
  ChevronRight,
  Ellipsis,
  Expand,
  Minimize2,
  Pencil,
  Route,
  X,
} from "lucide-react";
import {
  persist,
  loadLocal,
  useLibrary,
  statusNames,
  kindNames,
} from "../lib/atlas";
import { Sections } from "./Sections";
import { Prose } from "./Markdown";
const Editor = lazy(() => import("./Editor"));
import { Organize } from "./Research";
import { useCallback, useEffect, useState } from "react";
import { api, ApiError, errorMessage, type NoteDetail } from "../lib/api";

interface Props {
  path: string;
  back?: () => void;
  onVisit: (id: string) => void;
  onDirty: (value: boolean) => void;
  focus: boolean;
  toggleFocus: () => void;
  onOpen: (path: string) => void;
  onChange: () => void;
  onClose: () => void;
  onDeleted: () => void;
  onAuthLost: () => void;
}

export default function NotePane({
  path,
  onVisit,
  onDirty,
  focus,
  toggleFocus,
  back,
  onOpen,
  onChange,
  onClose,
  onDeleted,
  onAuthLost,
}: Props) {
  const { route, stars, toggleStar, show, byPath } = useLibrary();

  const [more, setMore] = useState(false);
  const [selection, setSelection] = useState("");
  const [candidate, setCandidate] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [rejected, setRejected] = useState<{ path: string; etag: string }>();
  const [note, setNote] = useState<NoteDetail | null>(null);
  const [draft, setDraft] = useState("");
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const load = useCallback(
    async (visit = false) => {
      setError(null);
      try {
        const loaded = await api.getNote(path, visit);
        if (visit) onVisit(path);
        setNote(loaded);
        setDraft(loaded.content);
      } catch (caught) {
        if (caught instanceof ApiError && caught.status === 401) {
          onAuthLost();
          return;
        }
        setError(errorMessage(caught));
      }
    },
    [path, onAuthLost, onVisit],
  );

  useEffect(() => {
    setEditing(false);
    setNote(null);
    const timer = setTimeout(() => void load(true), 0);
    return () => clearTimeout(timer);
  }, [load]);

  useEffect(() => {
    if (!saved) return;
    const timer = window.setTimeout(() => setSaved(false), 2000);
    return () => window.clearTimeout(timer);
  }, [saved]);

  const dirty = editing && note !== null && draft !== note.content;

  useEffect(() => {
    const update = (event: Event) => {
      if (!editing) void load();
      else if ((event as CustomEvent).detail === "append")
        setError("已有摘录并入，当前草稿已保留。请复制草稿并刷新后再编辑。");
    };
    window.addEventListener("inbox-filed", update);
    return () => window.removeEventListener("inbox-filed", update);
  }, [editing, load]);

  const save = async () => {
    if (!note) return;
    setBusy(true);
    setError(null);
    try {
      await api.saveNote(path, draft, note.etag);
      const fresh = await api.getNote(path);
      setNote(fresh);
      setDraft(fresh.content);
      setEditing(false);
      onChange();
      setSaved(true);
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 412) {
        setError(
          "这条笔记已被改动（磁盘或另一个标签页）。重新加载后再保存，避免覆盖。",
        );
      } else if (caught instanceof ApiError && caught.status === 401) {
        onAuthLost();
      } else {
        setError(errorMessage(caught));
      }
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!note) return;
    if (!window.confirm(`删除 ${note.path}？文件将从笔记库移除。`)) return;
    setBusy(true);
    try {
      await api.deleteNote(path);
      onDeleted();
    } catch (caught) {
      setError(errorMessage(caught));
      setBusy(false);
    }
  };

  const ref = useRef<HTMLElement>(null);
  const anchor = useRef<{ element: Element; fraction: number }>();
  function switchReadingMode() {
    const note = ref.current;
    const header = note?.querySelector(".reader-bar");
    if (note && header && !editing && !more && note.parentElement?.scrollTop) {
      const top = header.getBoundingClientRect().bottom;
      for (const element of note.querySelectorAll(".body > *")) {
        const rect = element.getBoundingClientRect();
        if (rect.height && rect.bottom > top) {
          anchor.current = {
            element,
            fraction: (top - rect.top) / rect.height,
          };
          break;
        }
      }
    }
    toggleFocus();
  }
  useLayoutEffect(() => {
    const pane = ref.current?.parentElement;
    const header = ref.current?.querySelector(".reader-bar");
    const saved = anchor.current;
    anchor.current = undefined;
    if (pane && header && saved?.element.isConnected) {
      const rect = saved.element.getBoundingClientRect();
      pane.scrollTop +=
        rect.top +
        saved.fraction * rect.height -
        header.getBoundingClientRect().bottom;
    }
  }, [focus]);
  useLayoutEffect(() => {
    const pane = ref.current?.parentElement;
    if (!note || !pane || editing || more) return;
    const key = "position:" + path;
    const saved = loadLocal<{ etag: string; y: number } | null>(key, null);
    if (saved?.etag === note.etag) pane.scrollTop = saved.y;
    let timer = 0;
    let y = pane.scrollTop;
    const store = () => persist(key, { etag: note.etag, y });
    const scroll = () => {
      y = pane.scrollTop;
      clearTimeout(timer);
      timer = window.setTimeout(store, 250);
    };
    pane.addEventListener("scroll", scroll);
    window.addEventListener("pagehide", store);
    return () => {
      pane.removeEventListener("scroll", scroll);
      window.removeEventListener("pagehide", store);
      clearTimeout(timer);
      store();
    };
  }, [note, path, editing, more]);
  useEffect(() => {
    const readSelection = () => {
      const sel = window.getSelection();
      const body = ref.current?.querySelector(".body");
      setSelection(
        sel?.anchorNode &&
          body?.contains(sel.anchorNode) &&
          body.contains(sel.focusNode)
          ? sel.toString().trim()
          : "",
      );
    };
    document.addEventListener("selectionchange", readSelection);
    return () => document.removeEventListener("selectionchange", readSelection);
  }, []);
  useEffect(() => {
    onDirty(dirty);
  }, [dirty, busy, onDirty]);
  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s" && editing) {
        e.preventDefault();
        if (!busy && dirty) void save();
      }
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  });
  if (error && !note) {
    return (
      <div className="pad">
        <p role="alert">{error}</p>
        <button onClick={onClose}>返回星图</button>
      </div>
    );
  }

  if (!note) return <p className="muted small">加载中…</p>;

  const future = note.meta.status === "future";
  const change = async (action: string) => {
    const name = candidate?.trim() || "";
    setBusy(true);
    setError(null);
    try {
      const saved = await api.change(note, action, name, reason);
      onChange();
      if (action === "reject") {
        setRejected(saved);
        setMore(false);
        return;
      }
      if (action === "create") setSaved(true);
      setCandidate(null);
      setReason("");
      await load();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const step = route.findIndex((s) => s.path === path);
  const destination = route.at(-1);
  const onward = step >= 0 ? route[step + 1] : undefined;
  const starred = stars.includes(path);
  const summary = byPath.get(path);
  const links = note.guidance.filter((s) => s.status !== "future");
  const ideas = note.guidance.filter((s) => s.status === "future");
  const related = note.backlinks.filter(
    (b) => !links.some((n) => n.path === b.path),
  );
  const next = links.length
    ? links
    : related.slice(0, 3).map((b) => ({ ...b, reason: "引用了这里" }));
  const body = note.body.trim();
  return (
    <article className="note" ref={ref}>
      <header className="reader-bar">
        {back && (
          <button title="上一篇" onClick={back}>
            <ArrowLeft />
          </button>
        )}
        <button title="返回星图" onClick={onClose}>
          <X />
        </button>
        <span className="spacer" />
        {saved && <small role="status">已保存</small>}
        {editing ? (
          <>
            <button
              onClick={() => {
                setDraft(note.content);
                setEditing(false);
                setError(null);
              }}
              disabled={busy}
            >
              取消
            </button>
            <button
              className="primary"
              onClick={save}
              disabled={busy || !dirty}
            >
              保存
            </button>
          </>
        ) : (
          <>
            {!future && <Sections version={note.etag} />}
            {!future && (
              <button
                aria-pressed={starred}
                title={starred ? "取消收藏" : "收藏笔记"}
                onClick={() => toggleStar(path)}
              >
                <Bookmark fill={starred ? "currentColor" : "none"} />
              </button>
            )}
            <button
              title={focus ? "退出专注" : "专注阅读"}
              onClick={switchReadingMode}
            >
              {focus ? <Minimize2 /> : <Expand />}
            </button>
            <button
              title="编辑笔记"
              onClick={() => {
                setEditing(true);
                setMore(false);
                ref.current?.parentElement?.scrollTo(0, 0);
              }}
            >
              <Pencil />
            </button>
            <button
              title="更多操作"
              aria-expanded={more}
              onClick={() => {
                if (!more) ref.current?.parentElement?.scrollTo(0, 0);
                setMore(!more);
              }}
            >
              <Ellipsis />
            </button>
          </>
        )}
      </header>
      <div className="page">
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        {more && (
          <div className="tools">
            {!future && (
              <>
                <button
                  onClick={() => {
                    show("route");
                    setMore(false);
                  }}
                >
                  <Route />
                  从这里寻径
                </button>
                <button
                  onClick={() => {
                    setCandidate("");
                    setMore(false);
                  }}
                >
                  添加未来节点
                </button>
                <select
                  aria-label="内容状态"
                  disabled={busy}
                  value={String(note.meta.status ?? "")}
                  onChange={(e) => change(e.target.value)}
                >
                  <option value="" disabled>
                    内容状态
                  </option>
                  {["stub", "outline", "complete"].map((s) => (
                    <option key={s} value={s}>
                      {statusNames[s]}
                    </option>
                  ))}
                </select>
                <Organize
                  note={note}
                  reload={() => {
                    onChange();
                    void load();
                  }}
                />
              </>
            )}
            <button className="danger" onClick={remove} disabled={busy}>
              删除笔记
            </button>
          </div>
        )}
        <div className="eyebrow">
          <i className={"dot " + String(note.meta.status)} />
          {future
            ? "可展开"
            : summary?.topic.join(" / ") ||
              statusNames[String(note.meta.status)] ||
              "笔记"}
        </div>
        <h2>{note.title}</h2>
        {!future && note.meta.reason && !editing ? (
          <blockquote className="origin">{String(note.meta.reason)}</blockquote>
        ) : null}
        {editing ? (
          <Suspense fallback={<small>加载编辑器…</small>}>
            <Editor title={note.title} value={draft} change={setDraft} />
          </Suspense>
        ) : (
          <>
            {future && (
              <div className="future">
                {note.meta.span ? (
                  <blockquote>{String(note.meta.span)}</blockquote>
                ) : null}
                <p>
                  {String(note.meta.reason || "把这个概念展开为一篇笔记。")}
                </p>
                {rejected ? (
                  <button
                    onClick={async () => {
                      try {
                        await api.change(rejected, "restore");
                        setRejected(undefined);
                        onChange();
                        await load();
                      } catch (e) {
                        setError(errorMessage(e));
                      }
                    }}
                  >
                    已拒绝 · 撤销
                  </button>
                ) : (
                  <>
                    <button
                      className="primary"
                      disabled={busy}
                      onClick={() => change("materialize")}
                    >
                      展开为笔记
                    </button>
                    <button disabled={busy} onClick={() => change("reject")}>
                      拒绝
                    </button>
                  </>
                )}
              </div>
            )}
            <Prose body={body} title={note.title} pending={note.pending} />
            {!future && (!body || body === "# " + note.title) && (
              <button className="quiet" onClick={() => setEditing(true)}>
                <Pencil />
                写下第一段
              </button>
            )}
            {!future && selection && (
              <div
                className="selection"
                onMouseDown={(e) => e.preventDefault()}
              >
                <button
                  onClick={() => {
                    show("capture", selection);
                    window.getSelection()?.removeAllRanges();
                  }}
                >
                  摘录
                </button>
                <button
                  onClick={() => {
                    setCandidate(selection.slice(0, 60));
                    window.getSelection()?.removeAllRanges();
                  }}
                >
                  留作线索
                </button>
              </div>
            )}
            {candidate !== null && (
              <form
                className="candidate"
                onSubmit={(e) => {
                  e.preventDefault();
                  void change("create");
                }}
              >
                <input
                  aria-label="未来节点名称"
                  autoFocus
                  value={candidate}
                  placeholder="想继续探索什么？"
                  onChange={(e) => setCandidate(e.target.value)}
                />
                <textarea
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="为什么感兴趣？（可选）"
                />
                <div>
                  <button
                    type="submit"
                    className="primary"
                    disabled={!candidate.trim() || busy}
                  >
                    保留线索
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setReason("");
                      setCandidate(null);
                    }}
                  >
                    取消
                  </button>
                </div>
              </form>
            )}
            {!future && (
              <nav className="trail">
                {onward && destination && (
                  <button
                    className="waypoint"
                    onClick={() => onOpen(onward.path)}
                  >
                    <small>
                      {route[0].title} 和 {destination.title} 有什么联系？
                    </small>
                    <span>下一站 · {onward.title}</span>
                    <ArrowUpRight />
                  </button>
                )}
                <h3>
                  <BookOpen />
                  可继续
                  <span className="spacer" />
                  <button
                    title="寻找两篇笔记之间的连接"
                    onClick={() => show("route")}
                  >
                    <Route />
                    寻径
                  </button>
                </h3>
                {next.slice(0, 3).map((item) => (
                  <button
                    key={item.path}
                    className="next"
                    onClick={() => onOpen(item.path)}
                  >
                    <span>
                      <b>{item.title}</b> <small>{item.reason}</small>
                    </span>
                    <ChevronRight />
                    {byPath.get(item.path)?.excerpt && (
                      <p>{byPath.get(item.path)?.excerpt}</p>
                    )}
                  </button>
                ))}
                {!next.length && !ideas.length && (
                  <button className="quiet" onClick={() => setCandidate("")}>
                    ＋ 留下一条探索线索
                  </button>
                )}
                {ideas.length > 0 && (
                  <details>
                    <summary>可展开 · {ideas.length}</summary>
                    {ideas.map((item) => (
                      <button key={item.path} onClick={() => onOpen(item.path)}>
                        {item.title}
                        <ArrowUpRight />
                      </button>
                    ))}
                  </details>
                )}
                {note.evidence.length > 0 && (
                  <details>
                    <summary>来源对照 · {note.evidence.length}</summary>
                    {note.evidence.map((s) => (
                      <button
                        className="evidence"
                        key={s.path}
                        onClick={() => onOpen(s.path)}
                      >
                        {s.title}
                        <small>
                          {[s.source, s.location].filter(Boolean).join(" · ")}
                        </small>
                        <blockquote>{s.excerpt}</blockquote>
                      </button>
                    ))}
                  </details>
                )}
                {note.backlinks.length > 0 && (
                  <details>
                    <summary>反向链接 · {note.backlinks.length}</summary>
                    {note.backlinks.map((b) => (
                      <button key={b.path} onClick={() => onOpen(b.path)}>
                        {b.title}
                        <small>
                          {b.kinds.map((k) => kindNames[k]).join(" · ")}
                        </small>
                      </button>
                    ))}
                  </details>
                )}
                {note.unlinked_mentions.length > 0 && (
                  <details>
                    <summary>
                      未链接提及 · {note.unlinked_mentions.length}
                    </summary>
                    {note.unlinked_mentions.map((b) => (
                      <button key={b.path} onClick={() => onOpen(b.path)}>
                        {b.title}
                        <ArrowUpRight />
                      </button>
                    ))}
                  </details>
                )}
              </nav>
            )}
          </>
        )}
      </div>
    </article>
  );
}
