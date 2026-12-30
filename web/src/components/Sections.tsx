import { useLayoutEffect, useRef, useState } from "react";
import { ListTree } from "lucide-react";

// Use the headings actually rendered by Markdown. This skips hashes in
// code samples and preserves the labels of links inside section headings.
export function Sections({ version }: { version: string }) {
  const anchor = useRef<HTMLDivElement>(null);
  const [headings, setHeadings] = useState<HTMLElement[]>([]);
  const [expanded, setExpanded] = useState(false);
  useLayoutEffect(() => {
    const note = anchor.current?.closest(".note");
    if (!note) return;
    setHeadings(
      Array.from(note.querySelectorAll<HTMLElement>(".body :is(h1,h2,h3,h4)")),
    );
    setExpanded(false);
  }, [version]);
  useLayoutEffect(() => {
    if (!expanded) return;
    function outside(e: PointerEvent) {
      if (!anchor.current?.contains(e.target as Node)) setExpanded(false);
    }
    function escape(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      setExpanded(false);
      anchor.current?.querySelector("button")?.focus();
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [expanded]);
  const base = Math.min(...headings.map((h) => Number(h.tagName[1])));
  return (
    <div ref={anchor} hidden={headings.length < 2}>
      <button
        title="文章目录"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        <ListTree />
      </button>
      {expanded && (
        <nav className="sections" aria-label="文章目录">
          <button
            onClick={() => {
              anchor.current?.closest(".note-pane")?.scrollTo(0, 0);
              setExpanded(false);
            }}
          >
            回到开头
          </button>
          {headings.map((heading, index) => (
            <button
              key={index}
              style={{
                paddingLeft: 10 + (Number(heading.tagName[1]) - base) * 14,
              }}
              onClick={() => {
                heading.scrollIntoView({ block: "start" });
                heading.tabIndex = -1;
                heading.focus({ preventScroll: true });
                setExpanded(false);
              }}
            >
              {heading.textContent}
            </button>
          ))}
        </nav>
      )}
    </div>
  );
}
