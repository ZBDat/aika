import { Organize } from "./Research";
import { useCallback, useEffect, useState } from "react";
import { api, ApiError, errorMessage, type NoteDetail } from "../lib/api";

interface Props {
  path: string;
  onOpen: (path:string) => void;
  onChange: () => void;
  onClose: () => void;
  onDeleted: () => void;
  onAuthLost: () => void;
}

export default function NotePane({ path, onOpen, onChange, onClose, onDeleted, onAuthLost }: Props) {
  const [note, setNote] = useState<NoteDetail | null>(null);
  const [draft, setDraft] = useState("");
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const load = useCallback(async (visit=false) => {
    setError(null);
    try {
      const loaded = await api.getNote(path,visit);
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
    const timer = setTimeout(() => void load(true), 0);
    return () => clearTimeout(timer);
  }, [load]);

  useEffect(() => {
    if (!saved) return;
    const timer = window.setTimeout(() => setSaved(false), 2000);
    return () => window.clearTimeout(timer);
  }, [saved]);

  const dirty = note !== null && draft !== note.content;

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

  const future = note.meta.status === "future";
  const change = async (action:string) => {
    const name = action === "create" ? window.prompt("未来节点名称",window.getSelection()?.toString().trim() || "") : "";
    if (name === null || (action === "create" && !name.trim())) return;
    const reason = action === "create" ? window.prompt("展开原因（可留空）") : "";
    if (reason === null) return;
    setBusy(true);
    try {
      const saved = await api.change(note,action,name,reason);
      onChange();
      if (action === "reject") {
        if (window.confirm("已拒绝，不再提议。是否撤销？")) {
          await api.change(saved,"restore");
          onChange();
        } else {
          onDeleted();
          return;
        }
      }
      await load();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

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
        {!editing && <button className="ghost" onClick={onClose} disabled={busy}>关闭</button>}
      </div>

      {!editing && <div className="note-toolbar">
        {future ? <>
          <button disabled={busy} onClick={() => change("materialize")}>展开为笔记</button>
          <button disabled={busy} onClick={() => change("reject")}>拒绝</button>
          <small>{String(note.meta.reason ?? "")}</small>
        </> : <>
          <select aria-label="内容状态" disabled={busy} value={String(note.meta.status ?? "")}
            onChange={e => change(e.target.value)}>
            <option disabled value="">内容状态</option>
            <option value="stub">骨架</option><option value="outline">提纲</option>
            <option value="complete">完整</option>
          </select>
          <button disabled={busy} onClick={() => change("create")}>＋ 未来节点</button>
        </>}
      </div>}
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
      {!editing && !future && <Organize note={note} reload={() => {onChange(); void load();}} />}
      {!editing && !future && <nav className="trail">
        {note.evidence.length > 0 && <details open>
          <summary>来源对照 · {note.evidence.length}</summary>
          {note.evidence.map(ref => <button key={ref.path} onClick={() => onOpen(ref.path)}>
            {ref.title}<small>{[ref.source, ref.location].filter(Boolean).join(" · ")}</small>
            <span style={{whiteSpace:"pre-wrap"}}>{ref.excerpt}</span>
          </button>)}
        </details>}
        {note.guidance.length > 0 && <strong>可继续</strong>}
        {note.guidance.map(item => <button key={item.path} onClick={() => onOpen(item.path)}>
          {item.title}<small>{item.reason}{item.status === "future" && " · 未来节点"}</small>
        </button>)}
        {note.backlinks.length > 0 && <details><summary>反向链接 · {note.backlinks.length}</summary>
          {note.backlinks.map(item => <button key={item.path} onClick={() => onOpen(item.path)}>
            {item.title}<small>{item.kinds.join(" · ")}</small></button>)}
        </details>}
        {note.unlinked_mentions.length > 0 && <details><summary>未链接提及 · {note.unlinked_mentions.length}</summary>
          {note.unlinked_mentions.map(item => <button key={item.path} onClick={() => onOpen(item.path)}>{item.title}</button>)}
        </details>}
      </nav>}
    </article>
  );
}
