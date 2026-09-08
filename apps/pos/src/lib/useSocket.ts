import { useEffect, useState } from "react";
import { io, type Socket } from "socket.io-client";
import { useAuth } from "./AuthContext";

const API_URL = import.meta.env.VITE_API_URL ?? "http://localhost:4000/api/v1";
const SOCKET_URL = API_URL.replace(/\/api\/v1\/?$/, "");

/**
 * The authenticated realtime transport (§11, §38). Screens layer their own
 * event listeners on top of this and use them only to trigger an
 * immediate refetch — the query's own polling interval is the source of
 * truth if the socket ever drops, so a lost connection degrades to
 * "slightly stale" rather than "broken" (§11's fallback-polling rule).
 *
 * Unlike apiClient.ts/receiptPdf.ts, this still connects through the
 * WebView's own network stack (socket.io-client), not the Tauri IPC proxy —
 * a persistent duplex connection doesn't fit that request/response bridge
 * the way a single fetch does. In the packaged desktop app with no network
 * adapter, this will fail to connect, same as a raw fetch() would; the
 * fallback-polling behavior above is exactly what keeps that from being a
 * real problem — screens still update, just on the polling interval instead
 * of instantly.
 */
export function useSocket(): Socket | null {
  const { accessToken } = useAuth();
  const [socket, setSocket] = useState<Socket | null>(null);

  useEffect(() => {
    if (!accessToken) {
      setSocket(null);
      return;
    }
    const instance = io(SOCKET_URL, { auth: { token: accessToken } });
    setSocket(instance);
    return () => {
      instance.disconnect();
    };
  }, [accessToken]);

  return socket;
}
