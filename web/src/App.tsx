import { useCallback, useEffect, useState } from "react";
import { api, ApiError } from "./lib/api";
import { useVaultEvents } from "./lib/useVaultEvents";
import GraphView from "./components/GraphView";
import Login from "./components/Login";
import Inbox from "./components/Inbox";
import { Research } from "./components/Research";
import NoteList from "./components/NoteList";
import NotePane from "./components/NotePane";

type View = { kind: "graph" } | { kind: "note"; path: string };

export default function App() {
  const [authenticated, setAuthenticated] = useState<boolean | null>(null);
  const [view, setView] = useState<View>({ kind: "graph" });
  const [refreshKey, setRefreshKey] = useState(0);

  const refresh = useCallback(() => setRefreshKey((value) => value + 1), []);
  const openNote = useCallback((path: string) => setView({ kind: "note", path }), []);
  const showGraph = useCallback(() => setView({ kind: "graph" }), []);

  useEffect(() => {
    api
      .me()
      .then((result) => setAuthenticated(result.authenticated))
      .catch(() => setAuthenticated(false));
  }, []);

  useVaultEvents(refresh);

  const handleAuthLost = useCallback(() => {
    setAuthenticated(false);
    setView({ kind: "graph" });
  }, []);

  const handleLogout = useCallback(async () => {
    try {
      await api.logout();
    } catch (error) {
      if (!(error instanceof ApiError)) console.error(error);
    }
    setAuthenticated(false);
    setView({ kind: "graph" });
  }, []);

  if (authenticated === null) {
    return <div className="center muted">加载中…</div>;
  }

  if (!authenticated) {
    return <Login onSuccess={() => setAuthenticated(true)} />;
  }

  const reading = view.kind === "note";

  return (
    <div className="app">
      <main className={reading ? "workspace reading" : "workspace"}>
        <aside className="sidebar">
          <Research open={path => {refresh(); openNote(path);}} />
          <Inbox context={reading ? view.path : ""} onChange={refresh} refreshKey={refreshKey} />
          <NoteList
            refreshKey={refreshKey}
            selectedPath={reading ? view.path : undefined}
            onOpen={openNote}
            onAuthLost={handleAuthLost}
          />
          <button className="logout ghost" onClick={handleLogout}>
            退出
          </button>
        </aside>

        <section className="graph-pane">
          <GraphView
            focusPath={reading ? view.path : undefined}
            allowExplore
            refreshKey={refreshKey}
            onOpen={openNote}
          />
        </section>

        {reading ? (
          <section className="note-pane">
            <NotePane
              key={view.path}
              onClose={showGraph}
              onOpen={openNote}
              onChange={refresh}
              path={view.path}
              onDeleted={() => {
                refresh();
                showGraph();
              }}
              onAuthLost={handleAuthLost}
            />
          </section>
        ) : null}
      </main>
    </div>
  );
}
