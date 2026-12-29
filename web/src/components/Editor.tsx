import CodeMirror from "@uiw/react-codemirror";
import { EditorView } from "@codemirror/view";
import { markdown } from "@codemirror/lang-markdown";
import {
  autocompletion,
  type CompletionContext,
} from "@codemirror/autocomplete";
import { useState, useMemo } from "react";
import { parseDocument } from "yaml";
import { useLibrary, resolve } from "../lib/atlas";
import { Prose } from "./Markdown";

const header = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;
export default function Editor({
  value,
  title,
  change,
}: {
  value: string;
  title: string;
  change: (s: string) => void;
}) {
  const { dark, items, path, links } = useLibrary();
  const extensions = useMemo(() => {
    function complete(ctx: CompletionContext) {
      const match = ctx.matchBefore(/\[\[[^\[\]|\n]*$/);
      if (!match) return null;
      const term = match.text.slice(2).toLowerCase();
      const candidates = items.filter(
        (n) =>
          n.path !== path &&
          [n.title, ...n.aliases].some((s) => s.toLowerCase().includes(term)),
      );
      return {
        from: match.from + 2,
        filter: false,
        options: candidates.slice(0, 40).flatMap((n) => {
          const name = [
            n.title,
            ...n.aliases,
            n.path.split("/").pop()!.slice(0, -3),
          ].find((s) => resolve(links, s) === n.path);
          if (!name) return [];
          return [
            {
              label: n.title,
              detail: n.topic.join(" · "),
              info: n.excerpt || n.path,
              apply: (
                view: EditorView,
                _option: unknown,
                from: number,
                to: number,
              ) => {
                const suffix =
                  view.state.sliceDoc(to, to + 2).match(/^\]{0,2}/)?.[0] ?? "";
                const insert = name + "]]";
                view.dispatch({
                  changes: { from, to: to + suffix.length, insert },
                  selection: { anchor: from + insert.length },
                });
              },
            },
          ];
        }),
      };
    }
    return [
      markdown(),
      EditorView.lineWrapping,
      autocompletion({ override: [complete], activateOnTypingDelay: 120 }),
    ];
  }, [items, path, links]);
  const [mode, setMode] = useState("正文");
  const [error, setError] = useState("");
  const match = value.match(header);
  const body = value.slice(match?.[0].length ?? 0);
  const meta = useMemo(() => parseDocument(match?.[1] || "{}"), [match?.[1]]);
  const raw = mode === "源码";
  function attribute(key: string, text: string) {
    const doc = meta.clone();
    if (doc.errors.length) {
      setError("请先在源码中修正属性格式");
      return;
    }
    const names = text
      .split(/[,，]/)
      .map((t) => t.trim())
      .filter(Boolean);
    if (names.length) doc.set(key, [...new Set(names)]);
    else doc.delete(key);
    change("---\n" + String(doc) + "---\n" + body);
  }
  const list = (key: string) => {
    const field = meta.get(key);
    if (!field) return "";
    return String((field as { toJSON?: () => unknown }).toJSON?.() ?? field);
  };
  return (
    <>
      <div className="tabs">
        {["正文", "属性", "源码", "预览"].map((t) => (
          <button key={t} aria-pressed={mode === t} onClick={() => setMode(t)}>
            {t}
          </button>
        ))}
      </div>
      {mode === "预览" ? (
        <Prose title={title} body={body} />
      ) : mode === "属性" ? (
        <form
          className="attributes"
          onSubmit={(e) => {
            e.preventDefault();
            setMode("正文");
          }}
        >
          <label>
            主题
            <input
              name="topic"
              onChange={(e) => attribute("topic", e.target.value)}
              defaultValue={list("topic")}
              placeholder="用逗号分隔，可跨主题"
            />
          </label>
          <label>
            别名
            <input
              name="aliases"
              onChange={(e) => attribute("aliases", e.target.value)}
              defaultValue={list("aliases")}
              placeholder="简称、外文名或同义词"
            />
          </label>
          {error && <small>{error}</small>}
          <button type="submit">应用到草稿</button>
        </form>
      ) : (
        <CodeMirror
          key={mode}
          value={raw ? value : body}
          theme={dark ? "dark" : "light"}
          extensions={extensions}
          basicSetup={{
            lineNumbers: raw,
            foldGutter: raw,
            highlightActiveLine: false,
            autocompletion: false,
          }}
          onChange={(s) => change(raw ? s : (match?.[0] ?? "") + s)}
        />
      )}
    </>
  );
}
