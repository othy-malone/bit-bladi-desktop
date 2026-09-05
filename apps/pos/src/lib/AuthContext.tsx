import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { LoginResponseBody, PublicUser } from "@bit-bladi/types";
import { apiRequest } from "./apiClient";

const REFRESH_TOKEN_KEY = "bitbladi.refreshToken";

interface AuthContextValue {
  user: PublicUser | null;
  accessToken: string | null;
  isLoading: boolean;
  login: (pin: string) => Promise<PublicUser>;
  logout: () => Promise<void>;
  // Re-fetches the current user (e.g. after editing your own name) — `user`
  // otherwise only updates at login, so a self-edit wouldn't show up in the
  // header until the next sign-in.
  refreshUser: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<PublicUser | null>(null);
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  const applySession = useCallback((data: LoginResponseBody & { refreshToken: string }) => {
    setUser(data.user);
    setAccessToken(data.accessToken);
    localStorage.setItem(REFRESH_TOKEN_KEY, data.refreshToken);
  }, []);

  const clearSession = useCallback(() => {
    setUser(null);
    setAccessToken(null);
    localStorage.removeItem(REFRESH_TOKEN_KEY);
  }, []);

  // Restore a session on page load using the stored refresh token, so a
  // reload doesn't force staff to log in again mid-shift.
  //
  // The refresh token is single-use (rotated on every call), so this must
  // fire at most once per mount — React 18 StrictMode intentionally
  // double-invokes effects in dev, and without this guard the two
  // concurrent /auth/refresh calls race on the same stored token: the
  // first rotates it and succeeds, the second then gets rejected as
  // invalid and logs out the session the first call just established.
  const hasAttemptedRestore = useRef(false);
  useEffect(() => {
    if (hasAttemptedRestore.current) {
      return;
    }
    hasAttemptedRestore.current = true;

    const storedRefreshToken = localStorage.getItem(REFRESH_TOKEN_KEY);
    if (!storedRefreshToken) {
      setIsLoading(false);
      return;
    }
    // keepalive: the refresh token is single-use and this call rotates it —
    // if the tab navigates again right after this fires, a non-keepalive
    // fetch can be aborted mid-flight, the server-side rotation is lost
    // client-side, and the next page load reuses the now-stale token and
    // gets silently logged out. keepalive lets the request complete.
    apiRequest<LoginResponseBody & { refreshToken: string }>("/auth/refresh", {
      method: "POST",
      body: { refreshToken: storedRefreshToken },
      keepalive: true,
    })
      .then(applySession)
      .catch(clearSession)
      .finally(() => setIsLoading(false));
  }, [applySession, clearSession]);

  const login = useCallback(
    async (pin: string) => {
      const data = await apiRequest<LoginResponseBody & { refreshToken: string }>("/auth/login", {
        method: "POST",
        body: { pin },
      });
      applySession(data);
      return data.user;
    },
    [applySession]
  );

  const refreshUser = useCallback(async () => {
    if (!accessToken) return;
    const updated = await apiRequest<PublicUser>("/auth/me", { accessToken });
    setUser(updated);
  }, [accessToken]);

  const logout = useCallback(async () => {
    const storedRefreshToken = localStorage.getItem(REFRESH_TOKEN_KEY);
    clearSession();
    if (storedRefreshToken) {
      await apiRequest("/auth/logout", { method: "POST", body: { refreshToken: storedRefreshToken } }).catch(
        () => undefined
      );
    }
  }, [clearSession]);

  // This is a shared terminal — closing the app must end the session, the
  // same as an explicit Log out (see StaffHeader), not just hide the
  // window. Without this, the stored refresh token survives a close and
  // silently logs whoever opens the app back in next as the previous
  // person — no PIN required. Tauri-only: isTauri() keeps the plain
  // browser dev workflow (npm run dev in a regular tab) unaffected, where
  // a closed tab persisting login is normal, expected web behavior.
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;

    import("@tauri-apps/api/core").then(({ isTauri }) => {
      if (cancelled || !isTauri()) return;
      return import("@tauri-apps/api/window");
    }).then((mod) => {
      if (cancelled || !mod) return;
      mod.getCurrentWindow()
        // No event.preventDefault() — the window closes immediately right
        // after this returns; it never waits on the revoke request below.
        .onCloseRequested(() => {
          const storedRefreshToken = localStorage.getItem(REFRESH_TOKEN_KEY);
          localStorage.removeItem(REFRESH_TOKEN_KEY);
          if (storedRefreshToken) {
            // Best-effort — keepalive so the revoke isn't aborted mid-flight
            // by the window actually closing right after this fires.
            apiRequest("/auth/logout", {
              method: "POST",
              body: { refreshToken: storedRefreshToken },
              keepalive: true,
            }).catch(() => undefined);
          }
        })
        .then((fn) => {
          if (cancelled) fn();
          else unlisten = fn;
        });
    });

    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  return (
    <AuthContext.Provider value={{ user, accessToken, isLoading, login, logout, refreshUser }}>
      {children}
    </AuthContext.Provider>
  );
}

// eslint-disable-next-line react-refresh/only-export-components -- context + hook are intentionally colocated
export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return ctx;
}
