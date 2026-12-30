export class ApiError extends Error {
  readonly status: number;
  readonly detail: string;

  constructor(status: number, detail: string) {
    super(detail);
    this.name = "ApiError";
    this.status = status;
    this.detail = detail;
  }
}

export interface Suggestion {
  path: string;
  title: string;
  reason: string;
  from?: string;
  status?: string;
}

export interface NoteSummary {
  snippet?: string;
  path: string;
  title: string;
  type: string | null;
  status: "stub" | "outline" | "complete" | "future" | "rejected" | null;
  level: number | null;
  topic: string[];
  updated: string | null;
}

export interface NoteLink {
  dst: string;
  kind: string;
}

export interface Backlink {
  path: string;
  title: string;
  kinds: string[];
}

export interface NoteDetail {
  pending: Record<string, string | null>;
  path: string;
  content: string;
  body: string;
  meta: Record<string, unknown>;
  etag: string;
  title: string;
  links: NoteLink[];
  backlinks: Backlink[];
  evidence: {
    path: string;
    title: string;
    source?: string;
    location?: string;
    excerpt: string;
  }[];
  guidance: Suggestion[];
  unlinked_mentions: Pick<Backlink, "path" | "title">[];
}

export interface GraphNode {
  heat: string;
  id: string;
  path: string | null;
  label: string;
  title: string;
  type: string | null;
  status: string | null;
  level: number | null;
  topic: string[];
  degree: number;
  missing: boolean;
}

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  kind: string;
  kinds: string[];
}

export interface GraphResponse {
  focus: string | null;
  depth: number;
  explore: boolean;
  truncated: boolean;
  total_nodes: number;
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export interface GraphParams {
  pin?: string[];
  focus?: string;
  depth?: number;
  explore?: boolean;
  limit?: number;
}

export interface NoteListResponse {
  items: NoteSummary[];
  total: number;
  limit: number;
  offset: number;
}

export interface SaveResponse {
  path: string;
  etag: string;
  created: boolean;
  title: string;
}

export interface ListParams {
  type?: string;
  status?: string;
  topic?: string;
  limit?: number;
}

export async function request<T>(
  url: string,
  init: RequestInit = {},
): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body !== undefined && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const response = await fetch(url, {
    credentials: "include",
    ...init,
    headers,
  });
  if (!response.ok) {
    let detail = response.statusText || `HTTP ${response.status}`;
    try {
      const data = (await response.json()) as { detail?: unknown };
      if (typeof data.detail === "string") detail = data.detail;
    } catch {
      // keep status text
    }
    throw new ApiError(response.status, detail);
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

function noteUrl(path: string): string {
  return "/api/notes/" + path.split("/").map(encodeURIComponent).join("/");
}

export interface Capture {
  text: string;
  context: string;
  source: string;
  location: string;
}

export interface Entry extends Capture {
  path: string;
  etag: string;
  created: string;
}

export const api = {
  gaps: () => request<{ items: NoteSummary[] }>("/api/views/gaps"),
  inbox: () => request<Entry[]>("/api/inbox"),
  capture: (data: Capture) =>
    request<Entry>("/api/inbox", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  file: (
    { path, etag }: Entry,
    action: string,
    title: string,
    target: string,
  ) =>
    request<{ path: string | null }>("/api/inbox/file", {
      method: "POST",
      body: JSON.stringify({ path, etag, action, title, target }),
    }),
  recent: () =>
    request<{ items: NoteSummary[]; suggestions: Suggestion[] }>(
      "/api/views/continue",
    ),
  search: (q: string) =>
    request<{ items: NoteSummary[] }>("/api/search?q=" + encodeURIComponent(q)),
  change: (
    note: { path: string; etag: string },
    action: string,
    name = "",
    reason = "",
  ) =>
    request<{ path: string; etag: string }>("/api/future", {
      method: "POST",
      body: JSON.stringify({
        path: note.path,
        etag: note.etag,
        action,
        name,
        reason,
      }),
    }),
  me: () => request<{ authenticated: boolean }>("/api/auth/me"),
  login: (password: string) =>
    request<{ authenticated: boolean }>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ password }),
    }),
  logout: () =>
    request<{ authenticated: boolean }>("/api/auth/logout", { method: "POST" }),

  listNotes: (params: ListParams = {}) => {
    const search = new URLSearchParams();
    if (params.type) search.set("type", params.type);
    if (params.status) search.set("status", params.status);
    if (params.topic) search.set("topic", params.topic);
    if (params.limit) search.set("limit", String(params.limit));
    const query = search.toString();
    return request<NoteListResponse>(`/api/notes${query ? `?${query}` : ""}`);
  },

  getNote: (path: string, visit = false) =>
    request<NoteDetail>(noteUrl(path) + "?visit=" + visit),

  saveNote: (path: string, content: string, etag?: string) =>
    request<SaveResponse>(noteUrl(path), {
      method: "PUT",
      body: JSON.stringify({ content }),
      headers: etag ? { "If-Match": `"${etag}"` } : { "If-None-Match": "*" },
    }),

  deleteNote: (path: string) =>
    request<{ deleted: boolean }>(noteUrl(path), { method: "DELETE" }),

  graph: (params: GraphParams = {}) => {
    const search = new URLSearchParams();
    if (params.focus) search.set("focus", params.focus);
    params.pin?.forEach((p) => search.append("pin", p));
    if (params.depth !== undefined) search.set("depth", String(params.depth));
    if (params.explore) search.set("explore", "true");
    if (params.limit !== undefined) search.set("limit", String(params.limit));
    const query = search.toString();
    return request<GraphResponse>(`/api/graph${query ? `?${query}` : ""}`);
  },

  health: () =>
    request<{ status: string; notes: number; links: number }>("/api/health"),
};

export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.detail;
  if (error instanceof Error) return error.message;
  return String(error);
}
