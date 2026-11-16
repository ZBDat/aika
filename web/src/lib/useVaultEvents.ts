import { useEffect, useRef } from "react";

interface VaultEvent {
  type: string;
  changes?: { path: string; change: string }[];
}

/** Subscribe to /api/events and call `onChange` when the vault is touched. */
export function useVaultEvents(onChange: () => void): void {
  const handler = useRef(onChange);
  handler.current = onChange;

  useEffect(() => {
    let socket: WebSocket | null = null;
    let timer: number | undefined;
    let disposed = false;

    const connect = () => {
      const protocol = window.location.protocol === "https:" ? "wss" : "ws";
      socket = new WebSocket(`${protocol}://${window.location.host}/api/events`);
      socket.onmessage = (event) => {
        try {
          const message = JSON.parse(event.data as string) as VaultEvent;
          if (message.type === "vault.changed") handler.current();
        } catch {
          // ignore malformed frames
        }
      };
      socket.onclose = () => {
        if (!disposed) timer = window.setTimeout(connect, 3000);
      };
    };

    connect();
    return () => {
      disposed = true;
      if (timer) window.clearTimeout(timer);
      socket?.close();
    };
  }, []);
}
