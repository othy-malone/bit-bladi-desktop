import { invoke, isTauri } from "@tauri-apps/api/core";

const API_URL = import.meta.env.VITE_API_URL ?? "http://localhost:4000/api/v1";

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string
  ) {
    super(message);
  }
}

// `fetch` itself throws (a plain TypeError, not ApiError) when the request
// never got a response at all — refused connection, DNS failure, etc. —
// as opposed to the server responding with an error status. Callers (e.g.
// LoginPage) need to tell these apart: showing "Incorrect PIN" for what's
// actually "can't reach the server" sent people chasing the wrong problem.
export class NetworkError extends Error {
  constructor(cause: unknown) {
    super("Could not reach the server");
    this.cause = cause;
  }
}

export interface RequestOptions {
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  body?: unknown;
  accessToken?: string | null;
  // Lets the request outlive a page unload that starts right after it fires
  // (e.g. the user navigates again immediately) instead of the browser
  // aborting it — used for the silent session-restore refresh call. Only
  // meaningful for the fetch() path (LAN/browser mode); the Tauri IPC path
  // below has no equivalent page-unload-abort concern.
  keepalive?: boolean;
}

/**
 * In the packaged desktop build, API calls go through this Rust-side proxy
 * (see proxy_api_request in src-tauri/src/lib.rs) instead of the WebView's
 * own fetch(). Chromium's network stack refuses ALL requests — including
 * loopback ones to the embedded server — whenever Windows reports no
 * active network adapter, which defeats the entire point of a standalone
 * offline app. Rust's HTTP client has no such dependency on the OS-level
 * "is there a network" signal the WebView uses, so this is what actually
 * lets the app work with Wi-Fi off. The LAN/browser deployment (apps/pos
 * running as a plain web page, no Tauri) has no IPC bridge to route
 * through, so it keeps using fetch() below — isTauri() tells these apart.
 */
async function apiRequestViaTauri<T>(path: string, options: RequestOptions): Promise<T> {
  let result: { status: number; body: unknown };
  try {
    result = await invoke<{ status: number; body: unknown }>("proxy_api_request", {
      req: {
        method: options.method ?? "GET",
        path,
        body: options.body ?? null,
        accessToken: options.accessToken ?? null,
      },
    });
  } catch (err) {
    throw new NetworkError(err);
  }

  if (result.status === 204) {
    return undefined as T;
  }

  const json = result.body as { data?: T; error?: { code?: string; message?: string } } | null;

  if (result.status < 200 || result.status >= 300) {
    throw new ApiError(result.status, json?.error?.code ?? "UNKNOWN", json?.error?.message ?? "Request failed");
  }

  return json?.data as T;
}

async function apiRequestViaFetch<T>(path: string, options: RequestOptions): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      method: options.method ?? "GET",
      headers: {
        "Content-Type": "application/json",
        ...(options.accessToken ? { Authorization: `Bearer ${options.accessToken}` } : {}),
      },
      body: options.body ? JSON.stringify(options.body) : undefined,
      keepalive: options.keepalive,
    });
  } catch (err) {
    throw new NetworkError(err);
  }

  if (res.status === 204) {
    return undefined as T;
  }

  const json = await res.json().catch(() => null);

  if (!res.ok) {
    throw new ApiError(res.status, json?.error?.code ?? "UNKNOWN", json?.error?.message ?? "Request failed");
  }

  return json.data as T;
}

export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  return isTauri() ? apiRequestViaTauri<T>(path, options) : apiRequestViaFetch<T>(path, options);
}
