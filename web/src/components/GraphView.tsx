import { diameter, isCrystal, isHollow, landmarks } from "../lib/constellation";
import Starfield from "./Starfield";
import GraphLights from "./GraphLights";
import { layoutOverview } from "../lib/layout";
import {
  ArrowLeft,
  Compass,
  Maximize,
  Minus,
  Plus,
  Pause,
  Play,
  Orbit,
} from "lucide-react";
import { useLibrary, kindNames, loadLocal, persist } from "../lib/atlas";
import { useEffect, useMemo, useRef, useState } from "react";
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
        surface: "#0a1220",
        text: "#dfebf9",
        muted: "#b9c9dd",
        complete: "#f1ce95",
        edge: "#a8bfdc",
      }
    : {
        surface: "#f4f6f8",
        text: "#253849",
        muted: "#526779",
        complete: "#955d1e",
        edge: "#536d84",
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
  const [graph, setGraph] = useState<Core>();
  const [picked, setPicked] = useState<string>();
  const [branch, setBranch] = useState<string>();
  const beforeBranch = useRef<{
    pan: { x: number; y: number };
    zoom: number;
  }>();
  const positionsRef = useRef(new Map<string, { x: number; y: number }>());
  const viewportRef = useRef<{
    pan: { x: number; y: number };
    zoom: number;
  } | null>(null);
  const laidOutRef = useRef(false);
  const onOpenRef = useRef(onOpen);
  onOpenRef.current = onOpen;

  const { byPath, dark, route, stars, show, refresh, open } = useLibrary();
  const [preference] = useState(() =>
    matchMedia("(prefers-reduced-motion: reduce)"),
  );
  const [reduced, setReduced] = useState(preference.matches);
  useEffect(() => {
    const changed = () => setReduced(preference.matches);
    preference.addEventListener("change", changed);
    return () => preference.removeEventListener("change", changed);
  }, [preference]);
  const [moving, setMoving] = useState(() => loadLocal("motion", true));
  const animate = moving && !reduced && !focusPath;
  const [hint, setHint] = useState<{ id: string; text: string }>();
  const showRef = useRef(show);
  showRef.current = show;
  const [data, setData] = useState<GraphResponse | null>(null);
  const [explore, setExplore] = useState(false);
  const [depth, setDepth] = useState(0);
  const local = depth > 0 && !route.length && !!(focusPath || branch);
  const focus = local ? focusPath || branch : undefined;
  const featured = useMemo(
    () => (data ? landmarks(data, stars) : []),
    [data, stars],
  );
  const pick = !focusPath && !route.length ? picked : undefined;
  const active = pick || focusPath || hint?.id || focus;
  const leaveBranch = () => {
    setPicked(undefined);
    setBranch(undefined);
    setDepth(0);
    setHint(undefined);
  };
  useEffect(() => {
    if (
      focusPath ||
      route.length ||
      (picked && !data?.nodes.some((n) => n.id === picked))
    )
      setPicked(undefined);
    if (
      route.length ||
      (branch &&
        !focusPath &&
        !byPath.has(branch) &&
        data?.focus === branch &&
        !data.nodes.length)
    )
      leaveBranch();
  }, [focusPath, route, byPath, branch, data, picked]);
  useEffect(() => {
    if (!picked && !branch) return;
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || focusPath || e.defaultPrevented) return;
      e.preventDefault();
      if (picked) setPicked(undefined);
      else leaveBranch();
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [picked, branch, focusPath]);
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

    setHint(undefined);
    const colors = palette(dark);
    const dense = data.nodes.length > 65;
    const elements: ElementDefinition[] = [
      ...data.nodes.map((node) => ({
        classes: [isHollow(node) ? "hollow" : "", isCrystal(node) ? "gold" : ""]
          .join(" ")
          .trim(),
        data: {
          size: diameter(node),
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
          relation:
            edge.kind === "mention" ? "" : kindNames[edge.kind] || edge.kind,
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
            shape: "ellipse",
            "background-color": colors.text,
            width: "data(size)",
            height: "data(size)",
            label: "data(label)",
            color: colors.text,
            "font-size": dense ? 15 : 12,
            "min-zoomed-font-size": dense ? 13 : 0,
            "font-family": '"Noto Serif CJK SC", "Songti SC", SimSun, serif',
            "text-outline-color": colors.surface,
            "text-outline-width": 2,
            "text-valign": "bottom",
            "text-margin-y": 10,
            "text-events": "yes",
            "text-wrap": "wrap",
            "text-overflow-wrap": "anywhere",
            "text-max-width": "120px",
          },
        },
        {
          selector: "node.gold",
          style: {
            "background-color": colors.complete,
            color: colors.complete,
          },
        },
        {
          selector: "node.hollow",
          style: {
            "background-color": colors.surface,
            "border-color": colors.text,
            "border-width": 1.35,
          },
        },
        {
          selector: 'node[missing="yes"]',
          style: { "border-style": "dashed", color: colors.muted },
        },
        { selector: 'node[heat="old"]', style: { opacity: 0.65 } },
        {
          selector: "node.landmark, node.path",
          style: { "min-zoomed-font-size": 0 },
        },
        {
          selector: "node.focused",
          style: {
            "font-weight": "bold",
            opacity: 1,
            "min-zoomed-font-size": 0,
          },
        },
        {
          selector: "node.faded",
          style: { opacity: 0.22 },
        },
        {
          selector: "edge",
          style: {
            width: 0.88,
            "line-color": colors.edge,
            opacity: 0.46,
            "curve-style": "bezier",
            ...(data.focus && !dense
              ? {
                  label: "data(relation)",
                  "font-size": 10,
                  color: colors.muted,
                  "text-outline-color": colors.surface,
                  "text-outline-width": 2,
                }
              : {}),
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
          style: { color: colors.complete, "font-weight": "bold", opacity: 1 },
        },
        {
          selector: "edge.faded",
          style: { opacity: 0.1 },
        },
      ],
    });

    cyRef.current = cy;
    setGraph(cy);
    if (import.meta.env.DEV) {
      (window as unknown as { __aikgCy?: Core }).__aikgCy = cy;
    }

    // Keep small maps legible after fitting a portrait viewport. Only
    // presentation scales with zoom; a tap never feeds back into the layout.
    let lastScale = 0;
    const sizeForZoom = () => {
      const zoom = cy.zoom();
      const scale = Math.min(2.4, Math.max(0.54, 1 / zoom));
      const compact = zoom < 0.85;
      if (Math.abs(scale - lastScale) < 0.015) return;
      lastScale = scale;
      cy.batch(() => {
        const nodes = cy.nodes();
        nodes.style({
          "font-size": (dense ? 14 : compact ? 12 : 16) * scale,
          "text-max-width": (compact ? 100 : 236) * scale,
          "text-margin-y": 14 * scale,
          "text-outline-width": 2 * scale,
        });
        nodes.forEach((node) => {
          const size = node.data("size") * scale;
          node.style({ width: size, height: size });
        });
        nodes.filter(".hollow").style("border-width", 1.45 * scale);
      });
    };
    cy.on("zoom", sizeForZoom);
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

    let started = false;
    const finishLayout = (fitView: boolean) => {
      if (started || cy.destroyed()) return;
      started = true;
      if (fitView && innerHeight > innerWidth && !data.focus && !dense) {
        const bounds = cy.nodes().boundingBox({ includeLabels: false });
        if (bounds.w > bounds.h)
          cy.nodes().positions((n) => ({
            x: n.position("y"),
            y: n.position("x"),
          }));
      }
      if (!data.focus && beforeBranch.current) {
        cy.viewport(beforeBranch.current);
        beforeBranch.current = undefined;
      } else if (fitView || data.focus) {
        cy.fit(undefined, Math.min(96, cy.width() * 0.16, cy.height() * 0.2));
        const path = current.current;
        if (path && cy.getElementById(path).nonempty())
          cy.center(cy.getElementById(path));
      }
      sizeForZoom();
    };

    let fallback = 0;
    if (!laidOutRef.current && dense) {
      layoutOverview(cy);
      laidOutRef.current = true;
      finishLayout(true);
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
        finishLayout(true);
      });
      fallback = window.setTimeout(() => {
        laidOutRef.current = true;
        finishLayout(true);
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
      finishLayout(false);
    }

    cy.on("tap", (event: EventObject) => {
      if (event.target === cy) setPicked(undefined);
    });
    cy.on("drag pan zoom", () => {
      setHint(undefined);
      cy.elements(".faded").removeClass("faded");
      container.style.cursor = "default";
    });
    cy.on("tap", "node", (event: EventObject) => {
      const path = event.target.data("path") as string;
      setHint(undefined);
      if (!path) showRef.current("new", event.target.data("label"));
      if (!path) return;
      if (current.current || routeRef.current.length) onOpenRef.current?.(path);
      else setPicked(path);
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
      else if (height > 0 && dh > height * 0.45)
        cy.fit(undefined, Math.min(65, width * 0.13));
      else cy.panBy({ x: dw / 2, y: dh / 2 });
    });
    observer.observe(container);

    return () => {
      // Only the initial layout or an explicit drag modifies coordinates.
      cy.nodes().forEach((node) => {
        saved.set(node.id(), { ...node.position() });
      });
      viewportRef.current = { pan: { ...cy.pan() }, zoom: cy.zoom() };
      observer.disconnect();
      window.clearTimeout(fallback);
      cy.destroy();
      cyRef.current = null;
    };
  }, [data, dark]);

  useEffect(() => {
    if (!graph || graph.destroyed()) return;
    graph.batch(() => {
      graph.nodes(".landmark").removeClass("landmark");
      for (const id of featured) graph.getElementById(id).addClass("landmark");
    });
  }, [graph, featured]);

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
    const id = focusPath || pick || focus;
    if (!id) return;
    const node = cy.getElementById(id) as NodeSingular;
    if (node.empty()) return;
    node.addClass("focused");
    if (!focusPath || route.length) return;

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
        { duration: reduced || !moving ? 0 : 340, easing: "ease-in-out" },
      );
    });
    return () => window.cancelAnimationFrame(timer);
  }, [focusPath, pick, focus, data, dark, route.length, reduced, moving]);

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
    <div
      className={[
        "graph",
        !animate && "still",
        branch && !focusPath && "local-map",
      ]
        .filter(Boolean)
        .join(" ")}
    >
      <Starfield />
      {allowExplore ? (
        <div className="graph-actions">
          {branch && !focusPath && !route.length && (
            <button onClick={leaveBranch} title="返回全图">
              <ArrowLeft />
              全图
            </button>
          )}
          {(focusPath || branch) && !route.length && (
            <select
              aria-label="图谱范围"
              value={depth}
              onChange={(e) =>
                Number(e.target.value) === 0
                  ? leaveBranch()
                  : setDepth(Number(e.target.value))
              }
            >
              {(!branch || focusPath) && <option value={0}>全库</option>}
              <option value={1}>一跳</option>
              <option value={2}>两跳</option>
            </select>
          )}
          <button
            title="显示未来节点和待补链接"
            aria-pressed={explore}
            className={explore ? "primary" : "ghost"}
            onClick={() => {
              setPicked(undefined);
              if (branch && explore && !byPath.has(branch)) leaveBranch();
              setExplore((value) => !value);
            }}
          >
            <Orbit />
            线索
          </button>
        </div>
      ) : null}

      {error ? <p className="error small">{error}</p> : null}

      <div className="graph-canvas" ref={containerRef} />

      {graph && graph === cyRef.current && (
        <GraphLights
          cy={graph}
          featured={featured}
          active={active}
          picked={pick}
          onRead={(p) => onOpen?.(p)}
          onExplore={(p) => {
            if (!branch)
              beforeBranch.current = {
                pan: { ...graph.pan() },
                zoom: graph.zoom(),
              };
            setPicked(undefined);
            setBranch(p);
            setDepth(1);
          }}
        />
      )}
      {hint && !pick && (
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
            disabled={reduced}
            title={
              reduced
                ? "已跟随系统减少动态效果"
                : moving
                  ? "暂停动效"
                  : "恢复动效"
            }
            onClick={() => {
              persist("motion", !moving);
              setMoving(!moving);
            }}
          >
            {moving && !reduced ? <Pause /> : <Play />}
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
