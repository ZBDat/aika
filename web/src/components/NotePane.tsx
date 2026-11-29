import { useCallback, useEffect, useState } from "react";
import { api, ApiError, errorMessage, type NoteDetail } from "../lib/api";

interface Props {
  path: string;
  onDeleted: () => void;
  onAuthLost: () => void;
}

export default function NotePane({ path, onDeleted, onAuthLost }: Props) {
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
    return <p className="error">{error}</p>;
  }

  if (!note) return <p className="muted small">加载中…</p>;

  return (
    <article className="note">
      <div className="note-toolbar">
        <h2>{note.title}</h2>
        <span className="spacer" />
        {saved ? <span className="ok small">已保存</span> : null}
        {dirty && !editing ? <span className="muted small">未保存</span> : null}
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
    </article>
  );
}
