import { useCallback, useEffect, useState } from "react";
import { api, ApiError } from "./lib/api";
import { useVaultEvents } from "./lib/useVaultEvents";
import Login from "./components/Login";
import NoteList from "./components/NoteList";
import NotePane from "./components/NotePane";

type View = { kind: "list" } | { kind: "note"; path: string };

export default function App() {
  const [authenticated, setAuthenticated] = useState<boolean | null>(null);
  const [view, setView] = useState<View>({ kind: "list" });
  const [refreshKey, setRefreshKey] = useState(0);

  const refresh = useCallback(() => setRefreshKey((value) => value + 1), []);

  useEffect(() => {
    api
      .me()
      .then((result) => setAuthenticated(result.authenticated))
      .catch(() => setAuthenticated(false));
  }, []);

  useVaultEvents(refresh);

  const handleAuthLost = useCallback(() => {
    setAuthenticated(false);
    setView({ kind: "list" });
  }, []);

  const handleLogout = useCallback(async () => {
    try {
      await api.logout();
    } catch (error) {
      if (!(error instanceof ApiError)) console.error(error);
    }
    setAuthenticated(false);
    setView({ kind: "list" });
  }, []);

  if (authenticated === null) {
    return <div className="center muted">加载中…</div>;
  }

  if (!authenticated) {
    return <Login onSuccess={() => setAuthenticated(true)} />;
  }

  return (
    <div className="app">
      <header className="topbar">
        <button className="brand" onClick={() => setView({ kind: "list" })}>
          aikg
        </button>
        <span className="muted small">输入 topic，长出自己的图</span>
        <span className="spacer" />
        <button className="ghost" onClick={handleLogout}>
          退出
        </button>
      </header>

      <main className="content">
        {view.kind === "list" ? (
          <NoteList
            refreshKey={refreshKey}
            onOpen={(path) => setView({ kind: "note", path })}
            onAuthLost={handleAuthLost}
          />
        ) : (
          <NotePane
            path={view.path}
            onBack={() => setView({ kind: "list" })}
            onDeleted={() => {
              refresh();
              setView({ kind: "list" });
            }}
            onAuthLost={handleAuthLost}
          />
        )}
      </main>
    </div>
  );
}
