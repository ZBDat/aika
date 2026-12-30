import { createContext, useContext } from "react";
import type { NoteSummary } from "./api";

export type Entry = NoteSummary & {
  excerpt?: string;
  last?: number;
  visits?: number;
  aliases: string[];
};
export type Atlas = {
  items: Entry[];
  links: Record<string, string>;
  ai: boolean;
};
export type Step = { path: string; title: string; via: string };
export type Panel =
  | "library"
  | "topic"
  | "new"
  | "capture"
  | "inbox"
  | "history"
  | "settings"
  | "route"
  | "gaps"
  | "stars";
export interface Library extends Atlas {
  byPath: Map<string, Entry>;
  stars: string[];
  toggleStar: (path: string) => void;
  open: (path: string) => void;
  show: (panel: Panel, text?: string) => void;
  refresh: () => void;
  dark: boolean;
  route: Step[];
  path?: string;
}
export const LibraryContext = createContext<Library | null>(null);
export function useLibrary() {
  return useContext(LibraryContext)!;
}
export function resolve(links: Atlas["links"], name: string) {
  const key = name.split("#")[0].trim().replace(/\s+/g, " ").toLowerCase();
  return Object.hasOwn(links, key) ? links[key] : undefined;
}
export const kindNames: Record<string, string> = {
  parents: "由此展开",
  part_of: "所属",
  prereq: "前置",
  related: "相关",
  contrast: "对照",
  sources: "来源",
  mention: "正文提及",
};
export const statusNames: Record<string, string> = {
  stub: "骨架",
  outline: "提纲",
  complete: "完整",
  future: "未来节点",
};
export function loadLocal<T>(key: string, fallback: T): T {
  try {
    return (
      JSON.parse(localStorage.getItem("aika:" + key) ?? "null") ?? fallback
    );
  } catch {
    return fallback;
  }
}
export function persist(key: string, value: unknown) {
  try {
    localStorage.setItem("aika:" + key, JSON.stringify(value));
  } catch {
    /* private browsing */
  }
}
