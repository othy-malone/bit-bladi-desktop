import { useCallback } from "react";
import { ApiError, apiRequest, type RequestOptions } from "./apiClient";
import { useAuth } from "./AuthContext";

/**
 * The one authenticated-request helper every page's queries/mutations go
 * through (previously duplicated verbatim in queries.ts and
 * managerQueries.ts — consolidated here so the fix below only has to exist
 * once). On a 401 — which in practice means "the access token expired"
 * (JWT_ACCESS_TTL defaults to 15m, and nothing else clears it mid-session)
 * — this transparently refreshes the session once via
 * AuthContext.refreshAccessToken() and retries the same request with the
 * new token, instead of every open page failing with "Couldn't load X" the
 * moment 15 minutes pass. If the refresh itself fails (the refresh token
 * is also gone — a real logout, not a bug), the original 401 propagates
 * and AuthContext has already cleared the session, so RequireAuth sends
 * the user back to the PIN screen on the next render.
 */
export function useAuthedRequest() {
  const { accessToken, refreshAccessToken } = useAuth();

  return useCallback(
    async <T,>(path: string, options?: Omit<RequestOptions, "accessToken">): Promise<T> => {
      try {
        return await apiRequest<T>(path, { ...options, accessToken });
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          const freshToken = await refreshAccessToken();
          return apiRequest<T>(path, { ...options, accessToken: freshToken });
        }
        throw err;
      }
    },
    [accessToken, refreshAccessToken]
  );
}
