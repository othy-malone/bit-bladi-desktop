import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { LoginResponseBody, PublicUser } from "@bit-bladi/types";
import { isTauri } from "@tauri-apps/api/core";
import { ApiError, NetworkError, apiRequest } from "./apiClient";

const REFRESH_TOKEN_KEY = "bitbladi.refreshToken";
const LAST_USER_ID_KEY = "bitbladi.lastUserId";

// Where the session is kept. The desktop app can have several POS windows
// open at once (each launch of the shortcut opens another), each signed in
// as a different person — so the session lives per window (sessionStorage:
// kept across a reload, gone when that window closes). One shared
// localStorage key would let a login in one window replace every other
// window's session at its next token refresh, and would sign a newly opened
// window straight in as someone else. The browser build keeps localStorage.
function sessionStore(): Storage {
  return isTauri() ? sessionStorage : localStorage;
}

// Whoever's session most recently ended involuntarily in this window (see
// clearSession below) -- LoginPage uses this to decide whether a stashed
// `state.from` page (RequireAuth's redirect) belongs to the person now
// logging in, or to someone else entirely. Deliberately a plain exported
// function reading the session store directly, not part of AuthContextValue --
// LoginPage needs this *before* the new session exists, so it can't come
// from the context's own (about-to-change) user.
export function getLastSessionUserId(): string | null {
  return sessionStore().getItem(LAST_USER_ID_KEY);
}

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
  // Exchanges the stored refresh token for a new access token — used by
  // useAuthedRequest (lib/useAuthedRequest.ts) to recover from an expired
  // access token (JWT_ACCESS_TTL defaults to 15m) mid-session, instead of
  // every open page failing with "Couldn't load X" the moment it expires.
  // Single-flight (see refreshPromiseRef below): if several queries hit a
  // 401 within the same moment, they all await the one in-flight refresh
  // rather than each spending the single-use refresh token themselves,
  // which would make every call but the first fail and force a real
  // logout. Throws (and clears the session) if the refresh token itself is
  // no longer valid — that's a real "please log in again", not a bug.
  refreshAccessToken: () => Promise<string>;
  // Change your own PIN — the only thing a must-change-PIN session can do.
  changePin: (currentPin: string, newPin: string) => Promise<PublicUser>;
  // First launch of a fresh install: create the Owner account and sign in.
  setupOwner: (name: string, pin: string) => Promise<PublicUser>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<PublicUser | null>(null);
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  // Mirrors `user` so clearSession (a stable useCallback with no deps) can
  // always read who was actually logged in at the moment it's called,
  // instead of a stale closed-over value.
  const userRef = useRef<PublicUser | null>(null);
  useEffect(() => {
    userRef.current = user;
  }, [user]);

  const applySession = useCallback((data: LoginResponseBody & { refreshToken: string }) => {
    setUser(data.user);
    setAccessToken(data.accessToken);
    sessionStore().setItem(REFRESH_TOKEN_KEY, data.refreshToken);
  }, []);

  const clearSession = useCallback(() => {
    // Record who this was *before* nulling it out -- see
    // getLastSessionUserId's doc comment for why LoginPage needs this.
    if (userRef.current) {
      sessionStore().setItem(LAST_USER_ID_KEY, userRef.current.id);
    }
    setUser(null);
    setAccessToken(null);
    sessionStore().removeItem(REFRESH_TOKEN_KEY);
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

    // Before the session moved to per-window storage, the desktop app kept
    // it in localStorage; a window that was force-closed or crashed left a
    // still-valid refresh token there, which nothing reads any more. Revoke
    // it and drop it — kept for the next launch only if the service can't
    // be reached yet (it may still be starting).
    if (isTauri()) {
      const legacyRefreshToken = localStorage.getItem(REFRESH_TOKEN_KEY);
      localStorage.removeItem(LAST_USER_ID_KEY);
      if (legacyRefreshToken) {
        apiRequest("/auth/logout", { method: "POST", body: { refreshToken: legacyRefreshToken } })
          .then(() => localStorage.removeItem(REFRESH_TOKEN_KEY))
          .catch((err) => {
            if (!(err instanceof NetworkError)) localStorage.removeItem(REFRESH_TOKEN_KEY);
          });
      }
    }

    const storedRefreshToken = sessionStore().getItem(REFRESH_TOKEN_KEY);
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

  // See the AuthContextValue doc comment for why this is single-flight.
  const refreshPromiseRef = useRef<Promise<string> | null>(null);
  const refreshAccessToken = useCallback((): Promise<string> => {
    if (refreshPromiseRef.current) {
      return refreshPromiseRef.current;
    }
    const storedRefreshToken = sessionStore().getItem(REFRESH_TOKEN_KEY);
    if (!storedRefreshToken) {
      clearSession();
      return Promise.reject(new Error("No session to refresh"));
    }
    const promise = apiRequest<LoginResponseBody & { refreshToken: string }>("/auth/refresh", {
      method: "POST",
      body: { refreshToken: storedRefreshToken },
    })
      .then((data) => {
        applySession(data);
        return data.accessToken;
      })
      .catch((err) => {
        clearSession();
        throw err;
      })
      .finally(() => {
        refreshPromiseRef.current = null;
      });
    refreshPromiseRef.current = promise;
    return promise;
  }, [applySession, clearSession]);

  const changePin = useCallback(
    async (currentPin: string, newPin: string) => {
      const send = (token: string | null) =>
        apiRequest<LoginResponseBody & { refreshToken: string }>("/auth/change-pin", {
          method: "POST",
          body: { currentPin, newPin },
          accessToken: token,
        });
      let data: LoginResponseBody & { refreshToken: string };
      try {
        data = await send(accessToken);
      } catch (err) {
        // The access token may simply have expired while this screen was open.
        if (!(err instanceof ApiError && err.status === 401)) throw err;
        data = await send(await refreshAccessToken());
      }
      applySession(data);
      return data.user;
    },
    [accessToken, applySession, refreshAccessToken]
  );

  const setupOwner = useCallback(
    async (name: string, pin: string) => {
      const data = await apiRequest<LoginResponseBody & { refreshToken: string }>("/auth/setup", {
        method: "POST",
        body: { name, pin },
      });
      applySession(data);
      return data.user;
    },
    [applySession]
  );

  const logout = useCallback(async () => {
    const storedRefreshToken = sessionStore().getItem(REFRESH_TOKEN_KEY);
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
          const storedRefreshToken = sessionStore().getItem(REFRESH_TOKEN_KEY);
          sessionStore().removeItem(REFRESH_TOKEN_KEY);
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
    <AuthContext.Provider
      value={{ user, accessToken, isLoading, login, logout, refreshUser, refreshAccessToken, changePin, setupOwner }}
    >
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
