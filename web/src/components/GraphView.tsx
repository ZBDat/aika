import { layoutOverview } from "../lib/layout";
import {
  Compass,
  Maximize,
  Minus,
  Plus,
  Pause,
  Play,
  Orbit,
} from "lucide-react";
import { useLibrary, kindNames, loadLocal, persist } from "../lib/atlas";
import { useEffect, useRef, useState } from "react";
import cytoscape, {
  type Core,
  type ElementDefinition,
  type EventObject,
  type LayoutOptions,
  type NodeSingular,
} from "cytoscape";
import cola from "cytoscape-cola";
import { api, request, errorMessage, type GraphResponse } from "../lib/api";

cytoscape.use(cola);

interface Props {
  focusPath?: string;
  allowExplore?: boolean;
  refreshKey?: number;
  onOpen?: (path: string) => void;
}

function palette(dark: boolean) {
  return dark
    ? {
        surface: "#1b3247",
        text: "#ebf2f8",
        border: "#9cb4cc",
        muted: "#89a8c0",
        outline: "#79d7cc",
        complete: "#efc681",
        missing: "#eb997e",
        edge: "#779fb9",
        halo: "#5da39e",
      }
    : {
        surface: "#fbfbf7",
        text: "#233643",
        border: "#73889b",
        muted: "#658390",
        outline: "#27897d",
        complete: "#af6e25",
        missing: "#b64534",
        edge: "#7898a8",
        halo: "#569c98",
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
  const viewportRef = useRef<{
    pan: { x: number; y: number };
    zoom: number;
  } | null>(null);
  const laidOutRef = useRef(false);
  const onOpenRef = useRef(onOpen);
  onOpenRef.current = onOpen;

  const { byPath, dark, route, show, refresh, open } = useLibrary();
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const [moving, setMoving] = useState(() => loadLocal("motion", !reduced));
  const motion = useRef(moving);
  motion.current = moving;
  const [hint, setHint] = useState<{ id: string; text: string }>();
  const showRef = useRef(show);
  showRef.current = show;
  const [data, setData] = useState<GraphResponse | null>(null);
  const [explore, setExplore] = useState(false);
  const [depth, setDepth] = useState(0);
  const local = depth > 0 && !route.length && !!focusPath;
  const focus = local ? focusPath : undefined;
  const current = useRef(focusPath);
  current.current = focusPath;
  const routeRef = useRef(route);
  routeRef.current = route;
  const sessionView = useRef<{ pan: { x: number; y: number }; zoom: number }>();
  const [pin, setPin] = useState<string>();
  const itinerary = route.map((n) => n.path).join("\n");
  useEffect(() => {
    if (!focusPath || local || route.length || !data?.truncated || data.focus)
      return;
    if (!data.nodes.some((n) => n.path === focusPath)) setPin(focusPath);
  }, [data, focusPath, local, route.length]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .graph({
        limit: 300,
        pin: itinerary ? itinerary.split("\n").slice(0, 60) : pin ? [pin] : [],
        explore: allowExplore ? explore : undefined,
        focus,
        depth,
      })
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
  }, [explore, allowExplore, refreshKey, focus, depth, itinerary, pin]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || !data) return;

    const colors = palette(dark);
    const dense = data.nodes.length > 65;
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
      minZoom: 0.08,
      maxZoom: 2.1,
      autounselectify: true,

      style: [
        {
          selector: "node",
          style: {
            "background-color": colors.surface,
            "border-color": colors.border,
            "border-width": 1.5,
            width: "mapData(degree, 0, 12, 13, 34)",
            height: "mapData(degree, 0, 12, 13, 34)",
            label: "data(label)",
            color: colors.text,
            "font-size": dense ? 15 : 12,
            "min-zoomed-font-size": dense ? 8 : 0,
            "font-family": "system-ui, sans-serif",
            "text-outline-color": dark ? "#0e1b2a" : "#f3f5f3",
            "text-outline-width": 2,
            "underlay-color": colors.muted,
            "underlay-opacity": 0.055,
            "underlay-padding": 5,
            "underlay-shape": "ellipse",
            "text-valign": "bottom",
            "text-margin-y": 8,
            "text-wrap": "wrap",
            "text-max-width": "120px",
            "transition-property": "opacity, border-width",
            "transition-duration": 150,
          },
        },
        {
          selector: 'node[status="outline"]',
          style: {
            "border-color": colors.outline,
            "border-width": 2,
            "underlay-color": colors.halo,
            "underlay-opacity": 0.16,
            "underlay-padding": 6,
          },
        },
        {
          selector: 'node[status="complete"]',
          style: {
            "background-color": colors.complete,
            "underlay-color": colors.complete,
            "underlay-opacity": 0.13,
            "underlay-padding": 7,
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
          style: {
            "underlay-color": colors.complete,
            "underlay-padding": 11,
            "underlay-opacity": 0.25,
            "font-weight": "bold",
          },
        },
        {
          selector: "node.faded",
          style: { opacity: 0.22 },
        },
        {
          selector: "edge",
          style: {
            width: 1.2,
            "line-color": colors.edge,
            opacity: 0.55,
            "curve-style": "bezier",
            "transition-property": "opacity",
            "transition-duration": 150,
          },
        },
        { selector: "edge[kind='parents']", style: { "line-style": "dashed" } },
        { selector: ".distant", style: { opacity: 0.18 } },
        {
          selector: "edge.path",
          style: { "line-color": colors.complete, width: 2.6, opacity: 1 },
        },
        {
          selector: "node.path",
          style: { "underlay-color": colors.complete, "underlay-opacity": 0.2 },
        },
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
    if (!data.nodes.some((node) => saved.has(node.id)) && data.nodes.length > 1)
      laidOutRef.current = false;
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
      if (
        motion.current &&
        (!dense || cy.zoom() > 0.6) &&
        !paused &&
        !document.hidden &&
        container.clientWidth &&
        now - last >= 50
      ) {
        last = now;
        const t = now / 1000;
        cy.nodes().forEach((node, index) => {
          const origin = base.get(node.id());
          if (!origin) return;
          node.position({
            x: origin.x + Math.sin(t * 0.22 + index * 1.9) * 4,
            y: origin.y + Math.cos(t * 0.17 + index * 2.7) * 4,
          });
        });
      }
      frame = window.requestAnimationFrame(drift);
    };

    const startDrift = (fitView: boolean) => {
      if (started || cy.destroyed()) return;
      started = true;
      if (fitView) {
        cy.fit(undefined, Math.min(90, cy.width() * 0.16, cy.height() * 0.2));
        const path = current.current;
        if (path && cy.getElementById(path).nonempty())
          cy.center(cy.getElementById(path));
      }
      rebase();
      last = performance.now();
      frame = window.requestAnimationFrame(drift);
    };

    let fallback = 0;
    if (!laidOutRef.current && dense) {
      layoutOverview(cy);
      laidOutRef.current = true;
      startDrift(true);
    } else if (!laidOutRef.current && cy.nodes().length > 0) {
      const layout = cy.layout({
        name: "cola",
        animate: false,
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
      const occupied = Array.from(saved.values());
      cy.nodes().forEach((node, index) => {
        if (saved.has(node.id())) return;
        const neighbor = node
          .neighborhood("node")
          .filter((n) => saved.has(n.id()))
          .first() as NodeSingular;
        const pan = cy.pan();
        const origin = neighbor.nonempty()
          ? neighbor.position()
          : {
              x: (cy.width() / 2 - pan.x) / cy.zoom(),
              y: (cy.height() / 2 - pan.y) / cy.zoom(),
            };
        for (let step = 0; step < 120; step++) {
          const theta = (index + step) * 2.39996;
          const radius = 98 + Math.floor(step / 7) * 55;
          const p = {
            x: origin.x + Math.cos(theta) * radius,
            y: origin.y + Math.sin(theta) * radius,
          };
          if (
            step === 119 ||
            occupied.every((q) => Math.hypot(q.x - p.x, q.y - p.y) > 88)
          ) {
            node.position(p);
            occupied.push(p);
            break;
          }
        }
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
    cy.on("drag pan zoom", () => setHint(undefined));
    cy.on("tap", "node", (event: EventObject) => {
      const path = event.target.data("path") as string;
      setHint(undefined);
      if (!path) showRef.current("new", event.target.data("label"));
      if (path && onOpenRef.current) onOpenRef.current(path);
    });
    cy.on("mouseover", "node", (event: EventObject) => {
      if (event.originalEvent?.type.startsWith("touch")) return;
      setHint({ id: event.target.id(), text: event.target.data("label") });
      cy.elements().addClass("faded");
      event.target.closedNeighborhood().removeClass("faded");
      container.style.cursor = "pointer";
    });
    cy.on("mouseover", "edge", (event: EventObject) => {
      const e = event.target;
      setHint({
        id: "",
        text:
          e.source().data("label") +
          " · " +
          kindNames[e.data("kind")] +
          " · " +
          e.target().data("label"),
      });
    });
    cy.on("mouseout", "node, edge", () => {
      setHint(undefined);
      cy.elements().removeClass("faded");
      container.style.cursor = "default";
    });

    let width = cy.width(),
      height = cy.height();
    const observer = new ResizeObserver(() => {
      if (!container.clientWidth || !container.clientHeight || cy.destroyed())
        return;
      cy.resize();
      const dw = cy.width() - width,
        dh = cy.height() - height;
      width = cy.width();
      height = cy.height();
      if ((!dw && !dh) || !started) return;
      cy.stop();
      const id = current.current;
      const node = id ? cy.getElementById(id) : null;
      if (routeRef.current.length) {
        const ids = new Set(routeRef.current.map((n) => n.path));
        const path = cy.nodes().filter((n) => ids.has(n.id()));
        if (path.length) cy.fit(path, Math.min(82, width * 0.16, height * 0.2));
      } else if (node?.nonempty()) cy.center(node);
      else cy.panBy({ x: dw / 2, y: dh / 2 });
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
  }, [data, dark]);

  useEffect(() => {
    const cy = cyRef.current;
    if (!cy) return;
    cy.elements().removeClass("path distant");
    if (!route.length) {
      if (sessionView.current) {
        cy.viewport(sessionView.current);
        sessionView.current = undefined;
      }
      return;
    }
    if (!sessionView.current)
      sessionView.current = { pan: { ...cy.pan() }, zoom: cy.zoom() };
    const ids = route.map((n) => n.path);
    const selected = cy.nodes().filter((n) => ids.includes(n.id()));
    selected.addClass("path");
    cy.edges().forEach((e) => {
      const a = ids.indexOf(e.source().id()),
        b = ids.indexOf(e.target().id());
      if (a >= 0 && b >= 0 && Math.abs(a - b) === 1) e.addClass("path");
    });
    cy.elements().not(".path").addClass("distant");
    if (selected.length) cy.fit(selected, Math.min(82, cy.width() * 0.16));
  }, [route, data, dark]);

  useEffect(() => {
    const cy = cyRef.current;
    if (!cy) return;
    cy.nodes().removeClass("focused");
    if (!focusPath || route.length) return;
    const node = cy.getElementById(focusPath) as NodeSingular;
    if (node.empty()) return;
    node.addClass("focused");

    const timer = window.requestAnimationFrame(() => {
      if (cy.destroyed()) return;
      cy.resize();
      const zoom = Math.max(
        cy.zoom(),
        data && data.nodes.length > 80 ? 0.85 : 0,
      );
      const position = node.position();
      cy.stop();
      cy.animate(
        {
          pan: {
            x: cy.width() / 2 - position.x * zoom,
            y: cy.height() / 2 - position.y * zoom,
          },
          zoom,
        },
        { duration: reduced ? 0 : 340, easing: "ease-in-out" },
      );
    });
    return () => window.cancelAnimationFrame(timer);
  }, [focusPath, data, dark, route.length, reduced]);

  const zoom = (factor: number) => {
    const cy = cyRef.current;
    if (cy)
      cy.zoom({
        level: cy.zoom() * factor,
        renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 },
      });
  };
  const [adding, setAdding] = useState(false);
  async function example() {
    if (
      !window.confirm(
        "将向空笔记库加入 9 篇可编辑的彩虹示例和 2 条未来线索。继续吗？",
      )
    )
      return;
    setAdding(true);
    try {
      const result = await request<{ path: string }>("/api/atlas/example", {
        method: "POST",
      });
      refresh();
      open(result.path);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setAdding(false);
    }
  }
  const empty = data !== null && data.nodes.length === 0;

  return (
    <div className="graph">
      {allowExplore ? (
        <div className="graph-actions">
          {focusPath && !route.length && (
            <select
              aria-label="图谱范围"
              value={depth}
              onChange={(e) => setDepth(Number(e.target.value))}
            >
              <option value={0}>全库</option>
              <option value={1}>一跳</option>
              <option value={2}>两跳</option>
            </select>
          )}
          <button
            aria-pressed={explore}
            className={explore ? "primary" : "ghost"}
            onClick={() => setExplore((value) => !value)}
          >
            <Orbit />
            探索
          </button>
        </div>
      ) : null}

      {error ? <p className="error small">{error}</p> : null}

      <div className="graph-canvas" ref={containerRef} />

      {hint && (
        <div className="hint">
          <b>{hint.text}</b>
          {byPath.get(hint.id)?.excerpt && (
            <p>{byPath.get(hint.id)?.excerpt}</p>
          )}
        </div>
      )}
      {!empty && (
        <div className="zoom">
          <button
            title={moving ? "暂停浮动" : "恢复浮动"}
            onClick={() => {
              persist("motion", !moving);
              setMoving(!moving);
            }}
          >
            {moving ? <Pause /> : <Play />}
          </button>
          <button
            title="适应画布"
            onClick={() => cyRef.current?.fit(undefined, 60)}
          >
            <Maximize />
          </button>
          <button title="缩小" onClick={() => zoom(0.8)}>
            <Minus />
          </button>
          <button title="放大" onClick={() => zoom(1.25)}>
            <Plus />
          </button>
        </div>
      )}
      {empty && (
        <div className="graph-empty">
          <Compass />
          <h2>{focus ? "此节点在探索层" : "从一个好奇的问题开始"}</h2>
          {focus ? (
            <button onClick={() => setExplore(true)}>打开探索</button>
          ) : (
            <>
              <button className="primary" onClick={() => show("new")}>
                写第一篇笔记
              </button>
              <button onClick={() => show("topic")}>创建主题骨架</button>
              <div>
                <button className="example" disabled={adding} onClick={example}>
                  试读示例 · 两个人看见的是同一道彩虹吗？
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
