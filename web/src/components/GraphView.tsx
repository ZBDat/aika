import { useEffect, useRef, useState } from "react";
import cytoscape, {
  type Core,
  type ElementDefinition,
  type EventObject,
  type LayoutOptions,
  type NodeSingular,
} from "cytoscape";
import cola from "cytoscape-cola";
import { api, errorMessage, type GraphResponse } from "../lib/api";

cytoscape.use(cola);

interface Props {
  focusPath?: string;
  allowExplore?: boolean;
  refreshKey?: number;
  onOpen?: (path: string) => void;
}

const EDGE_COLORS: Record<string, string> = {
  part_of: "#7f9c87",
  parents: "#9a8fbf",
  prereq: "#c2a15a",
  related: "#8098c0",
  contrast: "#c08585",
  sources: "#a8917d",
  mention: "#b3b0a7",
};

function palette() {
  const dark =
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-color-scheme: dark)").matches;
  return dark
    ? {
        surface: "#1d1d22",
        text: "#e8e6e1",
        border: "#3a3a44",
        muted: "#8f8c85",
        outline: "#d8b366",
        complete: "#6ea88f",
        missing: "#e2786f",
      }
    : {
        surface: "#ffffff",
        text: "#23221f",
        border: "#d8d6d0",
        muted: "#8a877f",
        outline: "#c99a3f",
        complete: "#3f6f5f",
        missing: "#b4453c",
      };
}

export default function GraphView({
  focusPath,
  allowExplore = false,
  refreshKey = 0,
  onOpen,
}: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const cyRef = useRef<Core | null>(null);
  const positionsRef = useRef(new Map<string, { x: number; y: number }>());
  const viewportRef = useRef<{ pan: { x: number; y: number }; zoom: number } | null>(
    null,
  );
  const laidOutRef = useRef(false);
  const onOpenRef = useRef(onOpen);
  onOpenRef.current = onOpen;

  const [data, setData] = useState<GraphResponse | null>(null);
  const [explore, setExplore] = useState(false);
  const [depth, setDepth] = useState(0);
  const focus = depth ? focusPath : undefined;
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .graph({ explore: allowExplore ? explore : undefined, focus, depth })
      .then((result) => {
        if (cancelled) return;
        setData(result);
        setError(null);
      })
      .catch((caught) => {
        if (!cancelled) setError(errorMessage(caught));
      });
    return () => {
      cancelled = true;
    };
  }, [explore, allowExplore, refreshKey, focus, depth]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || !data) return;

    const colors = palette();
    const elements: ElementDefinition[] = [
      ...data.nodes.map((node) => ({
        data: {
          id: node.id,
          label: node.label,
          path: node.path ?? "",
          status: node.status ?? "",
          degree: node.degree ?? 0,
          heat: node.heat,
          missing: node.missing ? "yes" : "no",
        },
      })),
      ...data.edges.map((edge) => ({
        data: {
          id: edge.id,
          source: edge.source,
          target: edge.target,
          kind: edge.kind,
        },
      })),
    ];

    const cy = cytoscape({
      container,
      elements,
      wheelSensitivity: 0.2,
      style: [
        {
          selector: "node",
          style: {
            "background-color": colors.surface,
            "border-color": colors.border,
            "border-width": 1.5,
            width: "mapData(degree, 0, 12, 18, 44)",
            height: "mapData(degree, 0, 12, 18, 44)",
            label: "data(label)",
            color: colors.text,
            "font-size": 11,
            "text-valign": "bottom",
            "text-margin-y": 4,
            "text-wrap": "wrap",
            "text-max-width": "120px",
            "transition-property": "opacity, border-width",
            "transition-duration": 150,
          },
        },
        {
          selector: 'node[status="outline"]',
          style: { "border-color": colors.outline, "border-width": 2.5 },
        },
        {
          selector: 'node[status="complete"]',
          style: {
            "background-color": colors.complete,
            "border-color": colors.complete,
          },
        },
        {
          selector: 'node[status="future"]',
          style: {
            "border-style": "dashed",
            "background-color": colors.surface,
            "border-color": colors.muted,
          },
        },
        {
          selector: 'node[missing="yes"]',
          style: {
            shape: "diamond",
            "background-color": colors.surface,
            "background-opacity": 0,
            "border-color": colors.missing,
            "border-style": "dashed",
            "border-width": 1.5,
            color: colors.missing,
            "font-size": 10,
          },
        },
        {
          selector: 'node[heat="hot"]',
          style: { "border-width": 4, "font-weight": "bold" },
        },
        {
          selector: 'node[heat="old"]',
          style: { opacity: 0.5 },
        },
        {
          selector: "node.focused",
          style: { "border-color": colors.complete, "border-width": 3.5 },
        },
        {
          selector: "node.faded",
          style: { opacity: 0.22 },
        },
        {
          selector: "edge",
          style: {
            width: 1.2,
            "line-color": colors.muted,
            opacity: 0.55,
            "curve-style": "bezier",
            "transition-property": "opacity",
            "transition-duration": 150,
          },
        },
        ...Object.entries(EDGE_COLORS).map(([kind, color]) => ({
          selector: `edge[kind="${kind}"]`,
          style: { "line-color": color },
        })),
        {
          selector: "edge.faded",
          style: { opacity: 0.1 },
        },
      ],
    });

    cyRef.current = cy;
    if (import.meta.env.DEV) {
      (window as unknown as { __aikgCy?: Core }).__aikgCy = cy;
    }

    const saved = positionsRef.current;
    cy.nodes().forEach((node) => {
      const position = saved.get(node.id());
      if (position) node.position(position);
    });
    if (viewportRef.current) {
      cy.viewport(viewportRef.current);
    }

    let base = new Map<string, { x: number; y: number }>();
    let paused = false;
    let started = false;
    let last = 0;
    let frame = 0;

    const rebase = () => {
      base = new Map(
        cy.nodes().map((node) => [node.id(), { ...node.position() }]),
      );
    };

    const drift = (now: number) => {
      if (!paused && now - last >= 40) {
        last = now;
        const t = now / 1000;
        cy.nodes().forEach((node, index) => {
          const origin = base.get(node.id());
          if (!origin) return;
          node.position({
            x: origin.x + Math.sin(t * 0.22 + index * 1.9) * 7,
            y: origin.y + Math.cos(t * 0.17 + index * 2.7) * 7,
          });
        });
      }
      frame = window.requestAnimationFrame(drift);
    };

    const startDrift = (fitView: boolean) => {
      if (started || cy.destroyed()) return;
      started = true;
      if (fitView) cy.fit(undefined, 40);
      rebase();
      last = performance.now();
      frame = window.requestAnimationFrame(drift);
    };

    let fallback = 0;
    if (!laidOutRef.current && cy.nodes().length > 0) {
      const layout = cy.layout({
        name: "cola",
        animate: true,
        maxSimulationTime: 1600,
        fit: false,
        padding: 40,
        randomize: true,
        avoidOverlap: true,
        handleDisconnected: true,
        nodeSpacing: 18,
        edgeLength: 130,
        ungrabifyWhileSimulating: false,
      } as LayoutOptions);
      cy.one("layoutstop", () => {
        laidOutRef.current = true;
        startDrift(true);
      });
      fallback = window.setTimeout(() => {
        laidOutRef.current = true;
        startDrift(true);
      }, 3000);
      layout.run();
    } else {
      cy.nodes().forEach((node) => {
        if (saved.has(node.id())) return;
        const neighbor = node.neighborhood("node").first() as NodeSingular;
        const origin = neighbor.nonempty()
          ? neighbor.position()
          : { x: cy.width() / 2, y: cy.height() / 2 };
        node.position({ x: origin.x + 28, y: origin.y + 28 });
      });
      startDrift(false);
    }

    const grabs = new Map<string, { x: number; y: number }>();
    cy.on("grab", "node", (event: EventObject) => {
      const node = event.target as NodeSingular;
      grabs.set(node.id(), { ...node.position() });
      paused = true;
    });
    cy.on("free", "node", (event: EventObject) => {
      const node = event.target as NodeSingular;
      const from = grabs.get(node.id());
      grabs.delete(node.id());
      paused = grabs.size > 0;
      // A tap also emits grab/free. Only apply the user's displacement,
      // never the animated offset of this node or its neighbours.
      const origin = base.get(node.id());
      if (!from || !origin) return;
      const to = node.position();
      origin.x += to.x - from.x;
      origin.y += to.y - from.y;
    });
    cy.on("tap", "node", (event: EventObject) => {
      const path = event.target.data("path") as string;
      if (path && onOpenRef.current) onOpenRef.current(path);
    });
    cy.on("mouseover", "node", (event: EventObject) => {
      cy.elements().addClass("faded");
      event.target.closedNeighborhood().removeClass("faded");
      container.style.cursor = event.target.data("path") ? "pointer" : "default";
    });
    cy.on("mouseout", "node", () => {
      cy.elements().removeClass("faded");
      container.style.cursor = "default";
    });

    const observer = new ResizeObserver(() => {
      cy.resize();
    });
    observer.observe(container);

    return () => {
      // Preserve drift centres across refreshes and local graph switches.
      for (const [id, origin] of base) saved.set(id, { ...origin });
      viewportRef.current = { pan: { ...cy.pan() }, zoom: cy.zoom() };
      observer.disconnect();
      window.clearTimeout(fallback);
      window.cancelAnimationFrame(frame);
      cy.destroy();
      cyRef.current = null;
    };
  }, [data]);

  useEffect(() => {
    const cy = cyRef.current;
    if (!cy) return;
    cy.nodes().removeClass("focused");
    if (!focusPath) return;
    const node = cy.getElementById(focusPath) as NodeSingular;
    if (node.empty()) return;
    node.addClass("focused");

    const timer = window.requestAnimationFrame(() => {
      if (cy.destroyed()) return;
      cy.resize();
      const zoom = Math.max(cy.zoom(), 1.1);
      const position = node.position();
      cy.animate(
        {
          pan: {
            x: cy.width() / 2 - position.x * zoom,
            y: cy.height() / 2 - position.y * zoom,
          },
          zoom,
        },
        { duration: 420, easing: "ease-in-out" },
      );
    });
    return () => window.cancelAnimationFrame(timer);
  }, [focusPath, data]);

  const empty = data !== null && data.nodes.length === 0;

  return (
    <div className="graph">
      {allowExplore ? (
        <div className="graph-actions">
          {focusPath && <select aria-label="图谱范围" value={depth} onChange={e => setDepth(Number(e.target.value))}>
            <option value={0}>全库</option><option value={1}>一跳</option><option value={2}>两跳</option>
          </select>}
          <button
            className={explore ? "primary" : "ghost"}
            onClick={() => setExplore((value) => !value)}
          >
            探索
          </button>
        </div>
      ) : null}

      {error ? <p className="error small">{error}</p> : null}

      <div className="graph-canvas" ref={containerRef} />

      {empty ? <p className="muted small graph-empty">没有可显示的笔记</p> : null}
    </div>
  );
}
