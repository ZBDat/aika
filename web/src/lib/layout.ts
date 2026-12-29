import {
  forceCenter,
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
  type SimulationNodeDatum,
} from "d3-force";
import type { Core } from "cytoscape";

interface Point extends SimulationNodeDatum {
  id: string;
}

// Keep d3's mutations local to the initial layout, never the API data or
// the saved anchors. Bound work even for disconnected nodes and cycles.
export function layoutOverview(cy: Core) {
  const nodes: Point[] = cy.nodes().map((n) => ({ id: n.id() }));
  const edges = cy
    .edges()
    .map((e) => ({ source: e.source().id(), target: e.target().id() }));
  const layout = forceSimulation(nodes)
    .stop()
    .force(
      "links",
      forceLink<Point, (typeof edges)[number]>(edges)
        .id((n) => n.id)
        .distance(92),
    )
    .force("repel", forceManyBody().strength(-280).distanceMax(700))
    .force("margin", forceCollide(42))
    .force("x", forceX(0).strength(0.035))
    .force("y", forceY(0).strength(0.065))
    .force("center", forceCenter())
    .alphaDecay(0.045);
  layout.tick(96);
  cy.batch(() => {
    for (const p of nodes)
      cy.getElementById(p.id).position({ x: p.x!, y: p.y! });
  });
}
