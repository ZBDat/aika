import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  History,
  Search,
  PanelLeftClose,
  X,
  Compass,
} from "lucide-react";
import { api, ApiError, errorMessage, request } from "./lib/api";
import {
  LibraryContext,
  loadLocal,
  persist,
  type Atlas,
  type Panel,
  type Step,
} from "./lib/atlas";
import { useVaultEvents } from "./lib/useVaultEvents";
import GraphView from "./components/GraphView";
import Login from "./components/Login";
import NoteList, { Mark } from "./components/NoteList";
import NotePane from "./components/NotePane";

export default function App() {
  const [auth, setAuth] = useState<boolean | null>(null);
  const [dark, setDark] = useState(() => loadLocal("dark", true));
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? "night" : "day";
    persist("dark", dark);
  }, [dark]);
  useEffect(() => {
    api
      .me()
      .then((r) => setAuth(r.authenticated))
      .catch(() => setAuth(false));
  }, []);
  const lost = useCallback(() => setAuth(false), []);
  if (auth === null) return <div className="center">正在展开星图…</div>;
  if (!auth) return <Login onSuccess={() => setAuth(true)} />;
  return (
    <Desk lost={lost} dark={dark} switchTheme={() => setDark((v) => !v)} />
  );
}

function Desk({
  lost,
  dark,
  switchTheme,
}: {
  lost: () => void;
  dark: boolean;
  switchTheme: () => void;
}) {
  const [atlas, setAtlas] = useState<Atlas>({
    items: [],
    links: {},
    ai: false,
  });
  const [refreshKey, setRefresh] = useState(0);
  const [error, setError] = useState("");
  const [stars, setStars] = useState<string[]>(() => loadLocal("stars", []));
  const [route, setRoute] = useState<Step[]>([]);
  const [nav, setNav] = useState({ paths: [] as string[], index: -1 });
  const path = nav.paths[nav.index];
  const [side, setSide] = useState(false);
  const [panel, setPanel] = useState<Panel>("library");
  const [seed, setSeed] = useState("");
  const [focus, setFocus] = useState(false);
  const dirty = useRef(false);

  const refresh = useCallback(() => setRefresh((v) => v + 1), []);
  useVaultEvents(refresh);
  const load = useCallback(() => {
    let active = true;
    request<Atlas>("/api/atlas")
      .then((data) => {
        if (active) {
          setAtlas(data);
          setError("");
        }
      })
      .catch((e) => {
        if (!active) return;
        if (e instanceof ApiError && e.status === 401) lost();
        else setError(errorMessage(e));
      });
    return () => {
      active = false;
    };
  }, [lost]);
  useEffect(load, [load, refreshKey]);
  const byPath = useMemo(
    () => new Map(atlas.items.map((i) => [i.path, i])),
    [atlas],
  );
  useEffect(() => {
    const compact = matchMedia("(max-width: 940px)");
    const change = () => {
      if (compact.matches) setSide(false);
      if (compact.matches) setFocus(false);
    };
    compact.addEventListener("change", change);
    return () => compact.removeEventListener("change", change);
  }, []);
  const guard = () =>
    !dirty.current || window.confirm("离开后将丢弃未保存的修改，继续吗？");
  function enter(next?: string) {
    if (next !== path && !guard()) return false;
    if (next !== path) dirty.current = false;
    if (!next) setFocus(false);
    if (matchMedia("(max-width: 940px)").matches) setSide(false);
    if (route.length && !route.some((s) => s.path === next)) setRoute([]);
    return true;
  }
  function open(next: string) {
    if (!enter(next) || next === path) return;
    setNav((n) => ({
      paths: [...n.paths.slice(0, n.index + 1), next],
      index: n.index + 1,
    }));
  }
  function move(index: number) {
    if (enter(nav.paths[index])) setNav({ ...nav, index });
  }
  function close() {
    if (enter()) setNav({ paths: [], index: -1 });
  }
  function show(name: Panel, text = "") {
    setFocus(false);
    setSide(true);
    setPanel(name);
    setSeed(text);
  }
  function search() {
    show("library");
    requestAnimationFrame(() =>
      document.querySelector<HTMLInputElement>(".search")?.select(),
    );
  }
  function toggleStar(id: string) {
    const next = stars.includes(id)
      ? stars.filter((k) => k !== id)
      : [id, ...stars];
    setStars(next);
    persist("stars", next);
  }
  function wander() {
    const choices = atlas.items.filter((n) => n.path !== path);
    const fresh = choices.filter((n) => !n.visits && n.excerpt);
    const rest = choices.filter((n) => n.excerpt);
    const pool = fresh.length ? fresh : rest.length ? rest : choices;
    if (pool.length) open(pool[Math.floor(Math.random() * pool.length)].path);
    else if (!path && atlas.items.length) open(atlas.items[0].path);
    else show("topic");
  }
  useEffect(() => {
    function keys(e: KeyboardEvent) {
      if (e.isComposing || e.defaultPrevented) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        search();
      } else if (e.key === "Escape") {
        if (focus) setFocus(false);
        else if (panel !== "library") show("library");
        else if (side) setSide(false);
        else if (path) close();
      }
    }
    const leave = (e: BeforeUnloadEvent) => {
      if (dirty.current) {
        e.preventDefault();
        e.returnValue = true;
      }
    };
    window.addEventListener("keydown", keys);
    window.addEventListener("beforeunload", leave);
    return () => {
      window.removeEventListener("keydown", keys);
      window.removeEventListener("beforeunload", leave);
    };
  });
  const toggle = () => setSide((v) => !v);
  const visit = useCallback(
    (p: string) =>
      setAtlas((a) => ({
        ...a,
        items: a.items.map((item) =>
          item.path === p
            ? { ...item, last: Date.now(), visits: (item.visits ?? 0) + 1 }
            : item,
        ),
      })),
    [],
  );
  return (
    <LibraryContext.Provider
      value={{
        ...atlas,
        byPath,
        stars,
        toggleStar,
        open,
        show,
        refresh,
        dark,
        route,
        path,
      }}
    >
      <main
        className={[
          "workspace",
          side ? "side-open" : "",
          path ? "reading" : "",
          focus ? "immersed" : "",
        ].join(" ")}
      >
        {side && (
          <button className="scrim" aria-label="收起侧栏" onClick={toggle} />
        )}
        <aside className="sidebar" hidden={!side || focus}>
          <NoteList
            {...{ panel, seed, switchTheme, refreshKey }}
            hide={toggle}
            logout={async () => {
              if (guard()) {
                await api.logout();
                lost();
              }
            }}
            onRoute={(steps) => {
              setRoute(steps);
              show("library");
              if (matchMedia("(max-width: 940px)").matches) setSide(false);
            }}
          />
        </aside>
        <section className="graph-pane">
          <div className="map-nav">
            <button
              className="atlas-toggle"
              title={side ? "收起目录" : "展开目录"}
              aria-expanded={side}
              onClick={toggle}
            >
              {side ? (
                <PanelLeftClose />
              ) : (
                <>
                  <Mark />
                  <span>Aika</span>
                </>
              )}
            </button>
            {!side && (
              <button className="map-search" title="搜索笔记" onClick={search}>
                <Search />
              </button>
            )}
            {nav.paths.length > 1 && (
              <>
                <button
                  title="后退"
                  disabled={nav.index <= 0}
                  onClick={() => move(nav.index - 1)}
                >
                  <ChevronLeft />
                </button>
                <button
                  title="前进"
                  disabled={nav.index >= nav.paths.length - 1}
                  onClick={() => move(nav.index + 1)}
                >
                  <ChevronRight />
                </button>
              </>
            )}
          </div>
          {error && (
            <button className="error" onClick={refresh}>
              {error} · 重试
            </button>
          )}
          <GraphView
            focusPath={path}
            allowExplore
            refreshKey={refreshKey}
            onOpen={open}
          />
          {route.length > 0 ? (
            <div className="route">
              <div>
                {route.map((s) => (
                  <span key={s.path}>
                    {s.via && <small>{s.via} →</small>}
                    <button
                      className={s.path === path ? "active" : ""}
                      onClick={() => open(s.path)}
                    >
                      {s.title}
                    </button>
                  </span>
                ))}
              </div>
              <button title="结束寻径" onClick={() => setRoute([])}>
                <X />
              </button>
            </div>
          ) : (
            atlas.items.length > 0 && (
              <div className="wander">
                <button title="阅读轨迹" onClick={() => show("history")}>
                  <History />
                  足迹
                </button>
                <button onClick={wander} title="优先打开一篇未读笔记">
                  <Compass />
                  漫游
                </button>
              </div>
            )
          )}
        </section>
        {path && (
          <section className="note-pane" key={path}>
            <NotePane
              path={path}
              onClose={close}
              onOpen={open}
              onAuthLost={lost}
              onChange={refresh}
              onDeleted={() => {
                dirty.current = false;
                refresh();
                close();
              }}
              onDirty={(v) => {
                dirty.current = v;
              }}
              onVisit={visit}
              focus={focus}
              toggleFocus={() => setFocus((v) => !v)}
              back={nav.index > 0 ? () => move(nav.index - 1) : undefined}
            />
          </section>
        )}
      </main>
    </LibraryContext.Provider>
  );
}
