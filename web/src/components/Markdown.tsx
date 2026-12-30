import Markdown from "react-markdown";
import gfm from "remark-gfm";
import type { Root, RootContent } from "mdast";
import { resolve, useLibrary } from "../lib/atlas";

// Transform only prose. Code samples and existing links remain literal.
function wiki() {
  return (tree: Root) => {
    function walk(items: RootContent[]) {
      for (let i = items.length - 1; i >= 0; i--) {
        const item = items[i];
        if (item.type === "text") {
          let offset = 0;
          const children: RootContent[] = [];
          for (const match of item.value.matchAll(
            /\[\[([^\[\]\n|]+)(?:\|([^\]\n]+))?\]\]/g,
          )) {
            const start = match.index!;
            children.push({
              type: "text",
              value: item.value.slice(offset, start),
            });
            children.push({
              type: "link",
              url: "#wiki-" + encodeURIComponent(match[1]),
              children: [{ type: "text", value: match[2] || match[1] }],
            });
            offset = start + match[0].length;
          }
          if (offset)
            items.splice(i, 1, ...children, {
              type: "text",
              value: item.value.slice(offset),
            });
        } else if (
          "children" in item &&
          item.type !== "link" &&
          item.type !== "linkReference"
        )
          walk(item.children);
      }
    }
    walk(tree.children);
  };
}

export function Prose({
  body,
  title,
  pending = {},
}: {
  body: string;
  title: string;
  pending?: Record<string, string | null>;
}) {
  const { links, open, show, byPath } = useLibrary();
  const text = body
    .trimStart()
    .replace(/^# (.+)(?:\n|$)/, (all, t: string) =>
      t.trim() === title ? "" : all,
    );
  return (
    <div className="body" tabIndex={0}>
      <Markdown
        remarkPlugins={[gfm, wiki]}
        components={{
          a: ({ href, children }) => {
            if (!href?.startsWith("#wiki-"))
              return href?.match(/^https?:\/\//i) ? (
                <a href={href} target="_blank" rel="noreferrer">
                  {children} ↗
                </a>
              ) : (
                <span>{children}</span>
              );
            let name;
            try {
              name = decodeURIComponent(href.slice(6));
            } catch {
              return <>{children}</>;
            }
            const key = name
              .split("#")[0]
              .trim()
              .toLowerCase()
              .replace(/\s+/g, " ");
            const candidate = Object.hasOwn(pending, key)
              ? pending[key]
              : undefined;
            const path = resolve(links, name) || candidate;
            if (path === null) return <>{children}</>;
            return (
              <button
                className={"wiki " + (path ? "" : "unresolved")}
                title={
                  path
                    ? byPath.get(path)?.excerpt || "查看探索线索"
                    : "查找或新建笔记"
                }
                onClick={() =>
                  path ? open(path) : show("new", name.split("#")[0])
                }
              >
                {children}
              </button>
            );
          },
          img: ({ alt }) => <em>{alt || "图片"}</em>,
          table: ({ children }) => (
            <div className="table-wrap">
              <table>{children}</table>
            </div>
          ),
        }}
      >
        {text}
      </Markdown>
    </div>
  );
}
