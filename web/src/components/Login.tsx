import { Mark } from "./NoteList";
import { useState } from "react";
import { api, errorMessage } from "../lib/api";

interface Props {
  onSuccess: () => void;
}

export default function Login({ onSuccess }: Props) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!password) return;
    setBusy(true);
    setError(null);
    try {
      await api.login(password);
      onSuccess();
    } catch (caught) {
      setError(errorMessage(caught));
      setPassword("");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="center">
      <form className="login-card" onSubmit={submit}>
        <Mark />
        <h1>Aika</h1>
        <p className="muted small">个人知识星图</p>
        <label className="field">
          <span>密码</span>
          <input
            type="password"
            autoComplete="current-password"
            autoFocus
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </label>
        {error ? <p className="error small">{error}</p> : null}
        <button type="submit" className="primary" disabled={busy || !password}>
          {busy ? "登录中…" : "进入"}
        </button>
      </form>
    </div>
  );
}
