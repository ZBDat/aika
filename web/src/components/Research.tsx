import { useEffect, useState } from "react";
import { resolve, useLibrary } from "../lib/atlas";
import {
  api,
  request,
  errorMessage,
  type NoteDetail,
  type NoteSummary,
} from "../lib/api";

function post<T>(path: string, data: unknown) {
  return request<T>("/api/" + path, {
    method: "POST",
    body: JSON.stringify(data),
  });
}

type Branch = { name: string; children: Branch[] };
function parse(text: string) {
  const root: Branch = { name: "", children: [] };
  const stack = [root];
  for (const line of text.split("\n").filter((s) => s.trim())) {
    const level = line.search(/\S/) / 2;
    if (!Number.isInteger(level) || !stack[level])
      throw Error("每深入一层请缩进两个空格，不能跳层");
    const node: Branch = { name: line.trim(), children: [] };
    stack[level].children.push(node);
    stack.length = level + 1;
    stack.push(node);
  }
  return root.children;
}
function outline(nodes: Branch[], prefix = ""): string {
  return nodes
    .map((n) => prefix + n.name + "\n" + outline(n.children, prefix + "  "))
    .join("");
}

export function Research({ open }: { open: (path: string) => void }) {
  const [topic, setTopic] = useState("");
  const [scope, setScope] = useState("");
  const [depth, setDepth] = useState(2);
  const [branching, setBranching] = useState(5);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const { ai, links } = useLibrary();
  const [review, setReview] = useState<Branch[] | null>(null);
  const [omitted, setOmitted] = useState<string[]>([]);
  const selected = (nodes: Branch[], prefix = ""): Branch[] =>
    nodes.flatMap((n, i) => {
      const key = prefix + "." + i;
      return omitted.includes(key)
        ? []
        : [{ name: n.name, children: selected(n.children, key) }];
    });
  const tree = (nodes: Branch[], prefix = ""): React.ReactNode =>
    nodes.map((n, i) => {
      const key = prefix + "." + i;
      const checked = !omitted.includes(key);
      return (
        <div className="branch" key={key}>
          <label>
            <input
              type="checkbox"
              checked={checked}
              onChange={() =>
                setOmitted((prev) =>
                  checked ? [...prev, key] : prev.filter((v) => v !== key),
                )
              }
            />
            <span>
              {n.name} {resolve(links, n.name) && <small>复用</small>}
            </span>
          </label>
          {checked && tree(n.children, key)}
        </div>
      );
    });
  function preview() {
    try {
      setReview(parse(text));
      setOmitted([]);
      setMessage("");
    } catch (e) {
      setMessage(errorMessage(e));
    }
  }
  async function generate(suggest: boolean) {
    setBusy(true);
    setMessage("");
    try {
      const params = { topic, scope, depth, branching };
      if (suggest) {
        const result = await post<Branch[]>("topics/suggest", params);
        setText(outline(result));
        setOmitted([]);
        setReview(result);
      } else {
        const result = await post<{
          path: string;
          created: number;
          reused: number;
        }>("topics", {
          ...params,
          nodes: review ? selected(review) : parse(text),
        });
        setMessage("新建 " + result.created + " · 复用 " + result.reused);
        setReview(null);
        setText("");
        setTopic("");
        setScope("");
        open(result.path);
      }
    } catch (e) {
      setMessage(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="inbox research">
      {review ? (
        <>
          <strong>{topic}</strong>
          <div className="tree">{tree(review)}</div>
          <button disabled={busy} onClick={() => setReview(null)}>
            返回编辑大纲
          </button>
        </>
      ) : (
        <>
          <input
            placeholder="主题"
            value={topic}
            onChange={(e) => setTopic(e.target.value)}
          />
          <input
            placeholder="范围说明"
            value={scope}
            onChange={(e) => setScope(e.target.value)}
          />
          <label>
            层数
            <input
              type="number"
              min={1}
              max={5}
              value={depth}
              onChange={(e) => setDepth(+e.target.value)}
            />
          </label>
          <label>
            每节点最多分支
            <input
              type="number"
              min={1}
              max={10}
              value={branching}
              onChange={(e) => setBranching(+e.target.value)}
            />
          </label>
          {ai && (
            <button
              disabled={busy || !topic.trim()}
              onClick={() => void generate(true)}
            >
              用 DeepSeek 拟大纲
            </button>
          )}
          <textarea
            rows={6}
            placeholder={
              "每行一个节点，子节点缩进两个空格\n例如：\n反射\n  镜面反射"
            }
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </>
      )}
      <button
        className="primary"
        disabled={
          busy ||
          !topic.trim() ||
          (!review && !text.trim()) ||
          (!!review && !selected(review).length)
        }
        onClick={() => (review ? void generate(false) : preview())}
      >
        {review ? "按大纲创建" : "预览并剪枝"}
      </button>

      {message && <small role="status">{message}</small>}
    </section>
  );
}

type Candidate = NoteSummary & { match?: string };
const kinds = {
  related: "相关",
  part_of: "上级概念",
  prereq: "前置知识",
  contrast: "对照",
  sources: "来源",
};

export function Organize({
  note,
  reload,
}: {
  note: NoteDetail;
  reload: () => void;
}) {
  const { ai } = useLibrary();
  const [kind, setKind] = useState("related");
  const [query, setQuery] = useState("");
  const [options, setOptions] = useState<Candidate[]>([]);
  const [target, setTarget] = useState("");
  const [preview, setPreview] = useState<{ content: string; etag: string }>();
  const [undo, setUndo] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [created, setCreated] = useState<{ path: string; etag: string }[]>([]);
  useEffect(() => {
    let active = true;
    const timer = setTimeout(async () => {
      try {
        const items = query.trim()
          ? (await api.search(query)).items
          : await request<Candidate[]>(
              "/api/duplicates?path=" + encodeURIComponent(note.path),
            );
        if (active) setOptions(items.filter((n) => n.path !== note.path));
      } catch (e) {
        if (active) setMsg(errorMessage(e));
      }
    }, 150);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [query, note]);
  async function run(action: string) {
    setBusy(true);
    setMsg("");
    const base = { path: note.path, etag: note.etag };
    try {
      if (action === "extract") {
        const sel = window.getSelection();
        if (
          !sel?.anchorNode ||
          !document.querySelector(".note .body")?.contains(sel.anchorNode) ||
          !sel.toString().trim()
        )
          throw Error("请先划选正文");
        const items = await post<typeof created>("future/extract", {
          ...base,
          selection: sel.toString(),
        });
        setCreated(items);
        setMsg("新增 " + items.length + " 个未来节点");
      } else if (action === "reject") {
        for (const item of created) await api.change(item, "reject");
        setCreated([]);
        setMsg("已拒绝本批候选");
      } else if (action === "undo") {
        await post("undo/" + undo, {});
        setUndo("");
        setMsg("已撤销合并");
      } else {
        const result = await post<{
          content: string;
          etag: string;
          undo: string;
        }>("organize", {
          ...base,
          kind,
          target,
          action,
          target_etag: preview?.etag,
        });
        if (action === "preview") {
          setPreview(result);
          return;
        }
        if (result.undo) setUndo(result.undo);
        setMsg(action === "merge" ? "已合并" : "关系已更新");
        setQuery("");
        setTarget("");
        setPreview(undefined);
      }
      reload();
    } catch (e) {
      setMsg(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="research">
      <div className="note-toolbar">
        {ai && (
          <button
            disabled={busy}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => run("extract")}
          >
            DeepSeek 提取选区
          </button>
        )}
        {!!created.length && (
          <button disabled={busy} onClick={() => run("reject")}>
            拒绝本批
          </button>
        )}
        {undo && (
          <button disabled={busy} onClick={() => run("undo")}>
            撤销合并
          </button>
        )}
        <small role="status">{msg}</small>
      </div>
      <details>
        <summary>
          关系与合并{" "}
          {!query && options.length ? " · 相似名称 " + options.length : ""}
        </summary>
        <input
          placeholder="查找另一篇笔记"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setTarget("");
            setPreview(undefined);
          }}
        />
        <select
          aria-label="目标笔记"
          value={target}
          onChange={(e) => {
            setTarget(e.target.value);
            setPreview(undefined);
          }}
        >
          <option value="">选择目标笔记</option>
          {options.map((n) => (
            <option key={n.path} value={n.path}>
              {n.title} · {n.path} {n.match && "同名：" + n.match}
            </option>
          ))}
        </select>
        <select
          aria-label="关系"
          value={kind}
          onChange={(e) => setKind(e.target.value)}
        >
          {Object.entries(kinds).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        <div className="note-toolbar">
          <button disabled={!target || busy} onClick={() => run("add")}>
            添加关系
          </button>
          <button disabled={!target || busy} onClick={() => run("remove")}>
            移除关系
          </button>
          <button disabled={!target || busy} onClick={() => run("preview")}>
            合并预览
          </button>
        </div>
        {preview && (
          <>
            <small>
              保留当前文件，归档 {target}。仅合并正文、别名、主题和关系。
            </small>
            <pre>{preview.content}</pre>
            <button disabled={busy} onClick={() => run("merge")}>
              确认并入当前笔记
            </button>
            <button onClick={() => setPreview(undefined)}>取消</button>
          </>
        )}
      </details>
    </div>
  );
}
