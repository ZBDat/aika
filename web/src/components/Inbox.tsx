import { useEffect, useState } from "react";
import { api, errorMessage, type Entry, type NoteSummary } from "../lib/api";

interface Props {
  seed: string;
  panel: string;
  context: string;
  refreshKey: number;
  onChange: () => void;
}

export default function Inbox({
  seed,
  panel,
  context,
  refreshKey,
  onChange,
}: Props) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const mode =
    panel === "capture" ? "write" : panel === "inbox" ? "read" : null;
  const [draft, setDraft] = useState({
    text: "",
    source: "",
    location: "",
    context: "",
  });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");

  useEffect(() => {
    let active = true;
    api
      .inbox()
      .then((items) => {
        if (active) setEntries(items);
      })
      .catch((e) => {
        if (active) setError(errorMessage(e));
      });
    return () => {
      active = false;
    };
  }, [refreshKey]);

  useEffect(() => {
    const timer = setTimeout(() => setNotice(""), 2500);
    return () => clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    if (panel === "capture") {
      setDraft((old) =>
        old.text || old.source || old.location
          ? seed
            ? { ...old, text: old.text + "\n" + seed }
            : old
          : { ...old, context, text: seed },
      );
    }
  }, [panel, seed]);

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="inbox">
      {error && <p className="error small">{error}</p>}
      {notice && <small role="status">{notice}</small>}
      {mode === "write" && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              const saved = await api.capture(draft);
              setEntries((items) => [
                saved,
                ...items.filter((item) => item.path !== saved.path),
              ]);
              setDraft({ text: "", source: "", location: "", context: "" });
              setNotice("已存入收件箱");
              onChange();
            });
          }}
        >
          {draft.context && <small>{draft.context}</small>}
          <textarea
            autoFocus
            rows={4}
            placeholder="摘录或想法"
            value={draft.text}
            onChange={(e) => setDraft({ ...draft, text: e.target.value })}
          />
          <input
            placeholder="书名或网址"
            value={draft.source}
            onChange={(e) => setDraft({ ...draft, source: e.target.value })}
          />
          <input
            placeholder="页码或章节"
            value={draft.location}
            onChange={(e) => setDraft({ ...draft, location: e.target.value })}
          />
          <button className="primary" disabled={!draft.text.trim() || busy}>
            存入收件箱
          </button>
        </form>
      )}
      {mode === "read" &&
        (entries.length ? (
          entries.map((entry) => (
            <Card
              key={entry.path}
              entry={entry}
              busy={busy}
              file={(action, title, target) => {
                if (action === "discard" && !window.confirm("丢弃这条摘录？"))
                  return;
                void run(async () => {
                  const result = await api.file(entry, action, title, target);
                  setEntries((items) =>
                    items.filter((item) => item.path !== entry.path),
                  );
                  setNotice(result.path ? "已整理到 " + result.path : "已丢弃");
                  if (
                    (action === "append" && result.path === context) ||
                    (action === "source" && entry.context === context)
                  ) {
                    window.dispatchEvent(
                      new CustomEvent("inbox-filed", { detail: action }),
                    );
                  }
                  onChange();
                });
              }}
            />
          ))
        ) : (
          <p className="muted small">收件箱为空</p>
        ))}
    </section>
  );
}

function Card({
  entry,
  busy,
  file,
}: {
  entry: Entry;
  busy: boolean;
  file: (action: string, title: string, target: string) => void;
}) {
  const [action, setAction] = useState("create");
  const [title, setTitle] = useState("");
  const [query, setQuery] = useState("");
  const [targets, setTargets] = useState<NoteSummary[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    if (action !== "append") return;
    let active = true;
    const timer = setTimeout(() => {
      (query.trim() ? api.search(query) : api.listNotes({ limit: 20 }))
        .then((data) => {
          if (active) setTargets(data.items);
        })
        .catch((e) => {
          if (active) setError(errorMessage(e));
        });
    }, 180);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [action, query]);

  return (
    <details>
      <summary>{entry.text.slice(0, 42)}</summary>
      <blockquote>{entry.text}</blockquote>
      <small>
        {[entry.source, entry.location, entry.context]
          .filter(Boolean)
          .join(" · ")}
      </small>
      <select
        aria-label="归位方式"
        value={action}
        onChange={(e) => setAction(e.target.value)}
      >
        <option value="create">新建笔记</option>
        <option value="source">记为来源</option>
        <option value="append">并入笔记</option>
        <option value="discard">丢弃</option>
      </select>
      {action === "append" ? (
        <>
          <input
            placeholder="查找目标笔记"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {error && <small>{error}</small>}
          {targets.map((note) => (
            <button
              disabled={busy}
              key={note.path}
              title={note.path}
              onClick={() => file(action, "", note.path)}
            >
              并入 · {note.title}
            </button>
          ))}
        </>
      ) : (
        <>
          {action !== "discard" && (
            <input
              placeholder="标题"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          )}
          <button
            disabled={busy || (action !== "discard" && !title.trim())}
            onClick={() => file(action, title, "")}
          >
            {action === "discard" ? "丢弃" : "确认归位"}
          </button>
        </>
      )}
    </details>
  );
}
