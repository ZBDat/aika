import { useEffect, useMemo, useState } from "react";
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
  const [items, setItems] = useState<NoteSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api
      .listNotes({ limit: 500 })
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
    return () => {
      cancelled = true;
    };
  }, [refreshKey, onAuthLost]);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return items;
    return items.filter((item) =>
      [item.title, item.path, ...item.topic].some((field) =>
        field.toLowerCase().includes(needle),
      ),
    );
  }, [items, query]);

  return (
    <section className="side-panel">
      <div className="side-head">
        <input
          className="search"
          placeholder="搜索"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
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

      {loading ? null : visible.length === 0 ? (
        <p className="muted small">没有笔记</p>
      ) : (
        <ul className="side-list">
          {visible.map((item) => (
            <li
              key={item.path}
              className={selectedPath === item.path ? "active" : undefined}
              onClick={() => onOpen(item.path)}
              title={item.path}
            >
              <span className={`dot status-${item.status ?? "stub"}`} />
              <span className="side-title">{item.title}</span>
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
