import type { GraphNode, GraphResponse } from "./api";

// Visual roles come from vault metadata. A high degree changes the size, never
// the click target's position or the meaning of an unfinished note.
export function isHollow(node: GraphNode) {
  return (
    node.missing ||
    node.status === "future" ||
    node.type === "future" ||
    node.type === "source" ||
    node.type === "bridge" ||
    node.topic.length > 1
  );
}

export function isCrystal(node: GraphNode) {
  return node.type === "crystal" || node.status === "complete";
}

export function diameter(node: GraphNode) {
  return (
    (isCrystal(node) ? 10 : 7) + Math.min(6, Math.log2(node.degree + 1) * 1.6)
  );
}

// Limit the number of competing highlights. Keep the ordering deterministic
// across viewport changes and use a note's ID, not its label, for selection.
export function landmarks(graph: GraphResponse, bookmarks: string[]) {
  const pinned = new Map(bookmarks.map((path, i) => [path, i]));
  const rank = (node: GraphNode) =>
    (pinned.has(node.id)
      ? 1000 - pinned.get(node.id)! / (1 + pinned.size)
      : 0) +
    (node.heat === "hot" ? 80 : 0) +
    (isCrystal(node) ? 40 : 0) +
    (node.type === "moc" || node.topic.length > 1 ? 20 : 0) +
    Math.min(node.degree, 15);
  return graph.nodes
    .filter((n) => n.path && n.status !== "future" && n.type !== "future")
    .map((n) => ({ id: n.id, score: rank(n) }))
    .filter((n) => n.score > 1)
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
    .slice(0, 2)
    .map((n) => n.id);
}
