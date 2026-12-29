import { useEffect, useState } from "react";
import { api, ApiError, errorMessage, type NoteSummary } from "../lib/api";

interface Props {
  refreshKey: number;
  onOpen: (path: string) => void;
  onAuthLost: () => void;
  selectedPath?: string;
}

export default function NoteList({
  refreshKey,
  onOpen,
  onAuthLost,
  selectedPath,
}: Props) {
  const [recent, setRecent] = useState<Awaited<ReturnType<typeof api.recent>>>();
  const [items, setItems] = useState<NoteSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [gaps, setGaps] = useState(false);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    const timer = window.setTimeout(() => {
      if (!selectedPath && !query.trim()) {
        api.recent().then(data => { if (!cancelled) setRecent(data); })
          .catch(e => { if (!cancelled) setError(errorMessage(e)); });
      }
      (gaps ? api.gaps() : query.trim() ? api.search(query.trim()) : api.listNotes({limit:500}))
      .then((result) => {
        if (cancelled) return;
        setItems(result.items);
        setError(null);
      })
      .catch((caught) => {
        if (cancelled) return;
        if (caught instanceof ApiError && caught.status === 401) onAuthLost();
        else setError(errorMessage(caught));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    }, query.trim() ? 180 : 0);
    return () => {
      clearTimeout(timer);
      cancelled = true;
    };
  }, [refreshKey, onAuthLost, query, selectedPath, gaps]);

  return (
    <section className="side-panel">
      <div className="side-head">
        <input
          className="search"
          placeholder="标题、别名或正文"
          value={query}
          onChange={(event) => { setGaps(false); setQuery(event.target.value); }}
        />
        <button
          className="primary add"
          onClick={() => setCreating((value) => !value)}
          aria-label={creating ? "取消新建" : "新建笔记"}
          title={creating ? "取消新建" : "新建笔记"}
        >
          {creating ? "×" : "+"}
        </button>
      </div>

      <button className="ghost" aria-pressed={gaps} onClick={() => { setQuery(""); setGaps(!gaps); }}>
        {gaps ? "返回全部笔记" : "查看知识缺口"}
      </button>
      {creating ? (
        <CreateNote
          onCancel={() => setCreating(false)}
          onCreated={(path) => {
            setCreating(false);
            onOpen(path);
          }}
        />
      ) : null}

      {error ? <p className="error small">{error}</p> : null}

      {!gaps && !selectedPath && !query.trim() && recent?.items.length ? (
        <details className="trail" open>
          <summary>接着上次读</summary>
          <button onClick={() => onOpen(recent.items[0].path)}>{recent.items[0].title}</button>
          {recent.suggestions.map(item => <button key={item.path} onClick={() => onOpen(item.path)}>
            {item.title}<small>{item.from} · {item.reason}</small>
          </button>)}
        </details>
      ) : null}
      {loading ? null : items.length === 0 ? (
        <p className="muted small">没有笔记</p>
      ) : (
        <ul className="side-list">
          {items.map((item) => (
            <li
              key={item.path}
              className={selectedPath === item.path ? "active" : undefined}
              onClick={() => onOpen(item.path)}
              title={item.path}
            >
              <span className={`dot status-${item.status ?? "stub"}`} />
              <span className="side-title">{item.title}{item.snippet && <small>{item.snippet}</small>}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

interface CreateProps {
  onCancel: () => void;
  onCreated: (path: string) => void;
}

function CreateNote({ onCancel, onCreated }: CreateProps) {
  const [title, setTitle] = useState("");
  const [path, setPath] = useState("notes/");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const heading = (title.trim() || "untitled").replace(/[\\/:*?"<>|]/g, "-");
    const typed = path.trim().replace(/^\/+/, "");
    const isDefaultPath = typed === "" || typed === "notes" || typed === "notes/";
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
      <button type="submit" className="primary" disabled={busy}>
        {busy ? "创建中…" : "创建"}
      </button>
      <button type="button" className="ghost" onClick={onCancel}>
        取消
      </button>
      {error ? <p className="error small full">{error}</p> : null}
    </form>
  );
}
