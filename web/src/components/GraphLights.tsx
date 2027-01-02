import { useLayoutEffect, useRef } from "react";
import type { Core } from "cytoscape";
import { BookOpen, Orbit } from "lucide-react";

interface Props {
  cy: Core;
  featured: string[];
  active?: string;
  picked?: string;
  onRead: (path: string) => void;
  onExplore: (path: string) => void;
}

// Compare the available space on each side of the selected node. Keep
// controls clear of the toolbar and prefer nearby gaps on small screens.
function placeMenu(cy: Core, id: string, bar: HTMLDivElement) {
  const node = cy.getElementById(id);
  if (node.empty()) {
    bar.hidden = true;
    return;
  }
  const { x, y } = node.renderedPosition();
  const width = cy.width(),
    height = cy.height();
  bar.hidden = x < 0 || x > width || y < 0 || y > height;
  if (bar.hidden) return;
  const w = bar.offsetWidth,
    h = bar.offsetHeight;
  const obstacles = cy.nodes().map((n) => n.renderedBoundingBox());
  const bottom = node.renderedBoundingBox().y2 + 14;
  const candidates = [
    [x - w / 2, y - 30 - h],
    [x - w / 2, bottom],
    [x - w - 24, y - h / 2],
    [x + 24, y - h / 2],
    [x - w / 2, y - 85 - h],
    [x - w / 2, bottom + 55],
  ];
  let best = Infinity;
  for (const [left, top] of candidates) {
    const a = Math.max(8, Math.min(width - w - 8, left));
    const b = Math.max(67, Math.min(height - h - 76, top));
    let cost = Math.hypot(a + w / 2 - x, b + h / 2 - y);
    for (const box of obstacles) {
      cost +=
        Math.max(0, Math.min(a + w, box.x2 + 6) - Math.max(a, box.x1 - 6)) *
        Math.max(0, Math.min(b + h, box.y2 + 6) - Math.max(b, box.y1 - 6));
    }
    if (cost < best) {
      best = cost;
      bar.style.left = a + "px";
      bar.style.top = b + "px";
    }
  }
}

// Use the same viewport and actual edge geometry as Cytoscape. No animation
// writes to the graph, and only the two landmarks and the focus need a halo.
export default function GraphLights({
  cy,
  featured,
  active,
  picked,
  onRead,
  onExplore,
}: Props) {
  const layer = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const ids =
    active && !featured.includes(active) ? [...featured, active] : featured;
  useLayoutEffect(() => {
    if (cy.destroyed()) return;
    const halos = Array.from(
      layer.current!.querySelectorAll<HTMLElement>(".halo"),
    );
    const paths = Array.from(layer.current!.querySelectorAll("path"));
    const center = active ? cy.getElementById(active) : null;
    const edges = center
      ?.connectedEdges()
      .filter((edge) => !edge.isLoop())
      .slice(0, 3);
    const sync = () => {
      if (cy.destroyed()) return;
      for (const halo of halos) {
        const node = cy.getElementById(halo.dataset.id!);
        halo.hidden = node.empty();
        if (halo.hidden) continue;
        const { x, y } = node.renderedPosition();
        const size = Math.max(5, node.renderedWidth()) + 16;
        halo.style.left = x + "px";
        halo.style.top = y + "px";
        halo.style.width = halo.style.height = size + "px";
        halo.classList.toggle(
          "quiet",
          node.hasClass("faded") || node.hasClass("distant"),
        );
        halo.classList.toggle("gold", node.hasClass("gold"));
      }
      edges?.forEach((edge, i) => {
        const source = edge.renderedSourceEndpoint(),
          target = edge.renderedTargetEndpoint();
        if (!source || !target) return;
        const [a, b] =
          edge.source().id() === active ? [source, target] : [target, source];
        // Cytoscape returns undefined for a straight edge, but its rendered
        // helper assumes the control point list is always an array.
        const c = edge.controlPoints()?.length
          ? edge.renderedControlPoints()[0]
          : undefined;
        const curve = c ? "Q" + c.x + " " + c.y + " " : "L";
        paths[i].setAttribute(
          "d",
          "M" + a.x + " " + a.y + curve + b.x + " " + b.y,
        );
      });
      if (picked && menu.current) placeMenu(cy, picked, menu.current);
    };
    sync();
    cy.on("render", sync);
    return () => {
      cy.off("render", sync);
    };
  }, [cy, featured, active, picked]);

  return (
    <div ref={layer} className="lights">
      {ids.map((id, i) => (
        <span
          key={id}
          data-id={id}
          aria-hidden="true"
          className={"halo" + (active === id ? " steady" : "")}
          style={{ animationDelay: i === 1 ? "-2.8s" : "0s" }}
        />
      ))}
      {active && (
        <svg key={active} aria-hidden="true">
          {[0, 1, 2].map((i) => (
            <path key={i} pathLength={1} />
          ))}
        </svg>
      )}
      {picked && (
        <div
          ref={menu}
          className="node-actions"
          role="group"
          aria-label="节点操作"
        >
          <button onClick={() => onRead(picked)}>
            <BookOpen />
            阅读
          </button>
          <button onClick={() => onExplore(picked)}>
            <Orbit />
            探索
          </button>
        </div>
      )}
    </div>
  );
}
