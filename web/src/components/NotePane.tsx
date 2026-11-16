import { useCallback, useEffect, useState } from "react";
import { api, ApiError, errorMessage, type NoteDetail } from "../lib/api";

interface Props {
  path: string;
  onBack: () => void;
  onDeleted: () => void;
  onAuthLost: () => void;
}

const KIND_LABELS: Record<string, string> = {
  part_of: "上下位",
  prereq: "前置",
  related: "相关",
  contrast: "对照",
  mention: "提及",
};

const STATUS_LABELS: Record<string, string> = {
  stub: "空壳",
  outline: "骨架",
  complete: "完成",
  future: "未来",
  rejected: "已拒绝",
};

export default function NotePane({ path, onBack, onDeleted, onAuthLost }: Props) {
  const [note, setNote] = useState<NoteDetail | null>(null);
  const [draft, setDraft] = useState("");
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const loaded = await api.getNote(path);
      setNote(loaded);
      setDraft(loaded.content);
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 401) {
        onAuthLost();
        return;
      }
      setError(errorMessage(caught));
    }
  }, [path, onAuthLost]);

  useEffect(() => {
    setEditing(false);
    setNote(null);
    void load();
  }, [load]);

  useEffect(() => {
    if (!saved) return;
    const timer = window.setTimeout(() => setSaved(false), 2000);
    return () => window.clearTimeout(timer);
  }, [saved]);

  const dirty = note !== null && draft !== note.content;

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
      setSaved(true);
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 412) {
        setError("这条笔记已被改动（磁盘或另一个标签页）。重新加载后再保存，避免覆盖。");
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
    if (!window.confirm(`删除 ${note.path}？文件会从 vault 移除，git 历史里仍可找回。`)) return;
    setBusy(true);
    try {
      await api.deleteNote(path);
      onDeleted();
    } catch (caught) {
      setError(errorMessage(caught));
      setBusy(false);
    }
  };

  if (error && !note) {
    return (
      <section>
        <div className="toolbar">
          <button className="ghost" onClick={onBack}>
            ← 返回
          </button>
        </div>
        <p className="error">{error}</p>
      </section>
    );
  }

  if (!note) return <p className="muted">加载中…</p>;

  const status = typeof note.meta.status === "string" ? note.meta.status : null;
  const type = typeof note.meta.type === "string" ? note.meta.type : null;
  const topics = Array.isArray(note.meta.topic)
    ? note.meta.topic.map(String)
    : typeof note.meta.topic === "string"
      ? [note.meta.topic]
      : [];
  const relations = note.links.filter((link) => link.kind !== "mention");
  const mentions = note.links.filter((link) => link.kind === "mention");

  return (
    <article className="note">
      <div className="toolbar sticky">
        <button className="ghost" onClick={onBack}>
          ← 返回
        </button>
        <div className="note-heading">
          <h2>{note.title}</h2>
          <span className="path">{note.path}</span>
        </div>
        <span className="spacer" />
        {saved ? <span className="ok small">已保存</span> : null}
        {dirty ? <span className="muted small">未保存</span> : null}
        {editing ? (
          <>
            <button
              className="ghost"
              onClick={() => {
                setDraft(note.content);
                setEditing(false);
                setError(null);
              }}
              disabled={busy}
            >
              取消
            </button>
            <button className="primary" onClick={save} disabled={busy || !dirty}>
              {busy ? "保存中…" : "保存"}
            </button>
          </>
        ) : (
          <button className="primary" onClick={() => setEditing(true)}>
            编辑
          </button>
        )}
        <button className="danger ghost" onClick={remove} disabled={busy}>
          删除
        </button>
      </div>

      {error ? <p className="error">{error}</p> : null}

      <div className="meta-row">
        {status ? (
          <span className={`chip status-${status}`}>{STATUS_LABELS[status] ?? status}</span>
        ) : null}
        {type ? <span className="chip">{type}</span> : null}
        {typeof note.meta.level === "number" ? (
          <span className="chip subtle">level {note.meta.level}</span>
        ) : null}
        {topics.map((topic) => (
          <span key={topic} className="chip subtle">
            {topic}
          </span>
        ))}
        <span className="muted small">更新于 {String(note.meta.updated ?? "—")}</span>
      </div>

      {editing ? (
        <textarea
          className="editor"
          value={draft}
          spellCheck={false}
          onChange={(event) => setDraft(event.target.value)}
        />
      ) : (
        <div className="body" tabIndex={0}>
          {note.body.trim() ? note.body : <span className="muted">（正文为空）</span>}
        </div>
      )}

      <aside className="relations">
        <div>
          <h3>关系</h3>
          {relations.length === 0 ? (
            <p className="muted small">还没有类型化边。</p>
          ) : (
            <ul>
              {relations.map((link) => (
                <li key={`${link.kind}:${link.dst}`}>
                  <span className="chip subtle">{KIND_LABELS[link.kind] ?? link.kind}</span>
                  <span>{link.dst}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div>
          <h3>提及</h3>
          {mentions.length === 0 ? (
            <p className="muted small">正文里没有 [[链接]]。</p>
          ) : (
            <ul>
              {mentions.map((link) => (
                <li key={`mention:${link.dst}`}>
                  <span className="muted">[[{link.dst}]]</span>
                </li>
              ))}
            </ul>
          )}
        </div>
        <details className="raw-meta">
          <summary className="small muted">frontmatter</summary>
          <pre>{JSON.stringify(note.meta, null, 2)}</pre>
        </details>
      </aside>
    </article>
  );
}
