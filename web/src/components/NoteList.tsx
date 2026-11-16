import { useEffect, useMemo, useState } from "react";
import { api, ApiError, errorMessage, type NoteSummary } from "../lib/api";

interface Props {
  refreshKey: number;
  onOpen: (path: string) => void;
  onAuthLost: () => void;
}

const STATUS_LABELS: Record<string, string> = {
  stub: "空壳",
  outline: "骨架",
  complete: "完成",
  future: "未来",
  rejected: "已拒绝",
};

export default function NoteList({ refreshKey, onOpen, onAuthLost }: Props) {
  const [items, setItems] = useState<NoteSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api
      .listNotes({ status: status || undefined, limit: 500 })
      .then((result) => {
        if (cancelled) return;
        setItems(result.items);
        setTotal(result.total);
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
  }, [refreshKey, status, onAuthLost]);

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
    <section>
      <div className="toolbar">
        <h2>
          笔记 <span className="muted small">{total}</span>
        </h2>
        <span className="spacer" />
        <input
          className="search"
          placeholder="按标题 / 路径 / topic 过滤"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <select value={status} onChange={(event) => setStatus(event.target.value)}>
          <option value="">全部状态</option>
          <option value="stub">空壳</option>
          <option value="outline">骨架</option>
          <option value="complete">完成</option>
          <option value="future">未来</option>
          <option value="rejected">已拒绝</option>
        </select>
        <button className="primary" onClick={() => setCreating((value) => !value)}>
          {creating ? "取消" : "新建"}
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

      {error ? <p className="error">{error}</p> : null}

      {loading ? (
        <p className="muted">加载中…</p>
      ) : visible.length === 0 ? (
        <div className="empty">
          <p>还没有笔记。</p>
          <p className="small muted">
            新建一条，或把 <code>.md</code> 放进 <code>vault/notes/</code>，这里会自动出现。
          </p>
        </div>
      ) : (
        <table className="notes">
          <thead>
            <tr>
              <th>标题</th>
              <th>状态</th>
              <th>类型</th>
              <th>层级</th>
              <th>更新</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((item) => (
              <tr key={item.path} onClick={() => onOpen(item.path)}>
                <td>
                  <span className="title">{item.title}</span>
                  <span className="path">{item.path}</span>
                  {item.topic.length > 0 ? (
                    <span className="topics">
                      {item.topic.map((topic) => (
                        <span key={topic} className="chip subtle">
                          {topic}
                        </span>
                      ))}
                    </span>
                  ) : null}
                </td>
                <td>
                  {item.status ? (
                    <span className={`chip status-${item.status}`}>
                      {STATUS_LABELS[item.status] ?? item.status}
                    </span>
                  ) : (
                    <span className="muted">—</span>
                  )}
                </td>
                <td className="muted">{item.type ?? "—"}</td>
                <td className="muted">{item.level ?? "—"}</td>
                <td className="muted small">{item.updated ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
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
