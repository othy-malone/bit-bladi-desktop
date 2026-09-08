import { invoke, isTauri } from "@tauri-apps/api/core";
import type { MenuItemDto } from "@bit-bladi/types";
import { ApiError, NetworkError } from "./apiClient";

const API_URL = import.meta.env.VITE_API_URL ?? "http://localhost:4000/api/v1";

/**
 * Fetches a PDF (authenticated, so a plain `<a href>` can't be used) and
 * returns a blob URL for it. Callers render this inside the app's own
 * <PdfPreviewOverlay> (via usePdfPreview) rather than a popup window — a
 * separate window has no way for the app to put its own Back button on it
 * and previously left the user stuck with only the raw PDF viewer's own
 * navigation, or closing the window, to get back to the POS (§ global
 * navigation fix). The caller owns the returned URL and must revoke it
 * (usePdfPreview's `close` does this) once the preview is dismissed.
 *
 * Routes through the Tauri IPC proxy (proxy_api_request_binary in
 * src-tauri/src/lib.rs) instead of fetch() whenever running as the desktop
 * app, for the same reason apiClient.ts's apiRequest does — see its own
 * comment. Every PDF this app opens goes through here (receipts, the
 * waiter's printed bill, business-day/shift reports), so leaving this on
 * fetch() alone would mean the app's single most-used offline action
 * (Print Bill) doesn't actually work with no network connection.
 */
async function fetchPdfBlobUrl(
  path: string,
  accessToken: string,
  method: "GET" | "POST" = "GET",
  body?: unknown
): Promise<string> {
  return isTauri()
    ? fetchPdfBlobUrlViaTauri(path, accessToken, method, body)
    : fetchPdfBlobUrlViaFetch(path, accessToken, method, body);
}

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function fetchPdfBlobUrlViaTauri(
  path: string,
  accessToken: string,
  method: "GET" | "POST",
  body: unknown
): Promise<string> {
  let result: { status: number; contentType: string | null; bodyBase64: string };
  try {
    result = await invoke("proxy_api_request_binary", {
      req: { method, path, body: body ?? null, accessToken },
    });
  } catch (err) {
    throw new NetworkError(err);
  }

  const bytes = base64ToBytes(result.bodyBase64);

  if (result.status < 200 || result.status >= 300) {
    // Error responses are JSON, not a PDF — decode as text to read them.
    const text = new TextDecoder().decode(bytes);
    const parsed = (() => {
      try {
        return JSON.parse(text) as { error?: { code?: string; message?: string } };
      } catch {
        return null;
      }
    })();
    throw new ApiError(result.status, parsed?.error?.code ?? "UNKNOWN", parsed?.error?.message ?? "Couldn't load the PDF");
  }

  // Uint8Array's buffer is typed as ArrayBufferLike (it could in principle
  // wrap a SharedArrayBuffer), but Blob's constructor requires a concrete
  // ArrayBuffer — bytes here is always a freshly allocated Uint8Array(n)
  // from base64ToBytes, so its backing buffer is always a real ArrayBuffer.
  const blob = new Blob([bytes as Uint8Array<ArrayBuffer>], { type: result.contentType ?? "application/pdf" });
  return URL.createObjectURL(blob);
}

async function fetchPdfBlobUrlViaFetch(
  path: string,
  accessToken: string,
  method: "GET" | "POST",
  body: unknown
): Promise<string> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (err) {
    throw new NetworkError(err);
  }
  if (!res.ok) {
    const errorBody = await res.json().catch(() => null);
    throw new ApiError(
      res.status,
      errorBody?.error?.code ?? "UNKNOWN",
      errorBody?.error?.message ?? "Couldn't load the PDF"
    );
  }
  const blob = await res.blob();
  return URL.createObjectURL(blob);
}

export function fetchReceiptPdf(receiptId: string, accessToken: string): Promise<string> {
  return fetchPdfBlobUrl(`/receipts/${receiptId}/pdf`, accessToken);
}

export function fetchBusinessDayPdf(businessDayId: string, accessToken: string): Promise<string> {
  return fetchPdfBlobUrl(`/business-days/${businessDayId}/pdf`, accessToken);
}

export function fetchShiftReportPdf(shiftId: string, accessToken: string): Promise<string> {
  return fetchPdfBlobUrl(`/shifts/${shiftId}/report/pdf`, accessToken);
}

/**
 * Marks the bill printed (or reprinted) and streams the PDF in one request
 * (see tableService.printBill) — there is deliberately no separate "fetch
 * the PDF" call. Pass `reprint: true` only after the user has confirmed the
 * "Bill already printed — print again?" dialog (§11); without it, a second
 * print attempt is rejected with BILL_ALREADY_PRINTED. `reason` is required
 * by the backend whenever `reprint` is true (product decision 2026-09-08:
 * bill reprints are manager-only and always need a reason) — the caller is
 * responsible for collecting it first (see BillReprintDialog).
 */
export function fetchBillPdf(
  tableId: string,
  accessToken: string,
  reprint = false,
  reason?: string
): Promise<string> {
  return fetchPdfBlobUrl(`/tables/${tableId}/bill/print`, accessToken, "POST", { reprint, reason });
}

/**
 * A menu item's uploaded photo (§ product decision 2026-09-09) — despite
 * the file/module name, `fetchPdfBlobUrl` above is generic binary-fetch
 * machinery, not actually PDF-specific, so it's reused as-is rather than
 * duplicated. `imageUrl` is `MenuItemDto.imageUrl` itself (already a full
 * servable path, e.g. `/menu/items/<id>/image` — see menuImageService),
 * used as-is rather than reconstructed from the item id. Callers should
 * only call this when `imageUrl` is non-null (menuController 404s
 * otherwise) and fall back to a placeholder icon when it's null.
 */
export function fetchMenuItemImageBlobUrl(imageUrl: string, accessToken: string): Promise<string> {
  return fetchPdfBlobUrl(imageUrl, accessToken);
}

function bytesToBase64(bytes: Uint8Array): string {
  // Chunked to avoid "Maximum call stack size exceeded" from spreading a
  // large array straight into String.fromCharCode at once (a real risk at
  // the 5 MB upload limit menuController enforces).
  const CHUNK_SIZE = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += CHUNK_SIZE) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK_SIZE));
  }
  return btoa(binary);
}

/**
 * Uploads a manager-picked photo for a menu item. The upload direction has
 * no existing helper to reuse (everything else in this app only ever reads
 * binary responses) — routes through the Tauri IPC proxy (proxy_api_upload
 * in src-tauri/src/lib.rs) instead of fetch() whenever running as the
 * desktop app, for the same offline reason as every other call in this
 * file; a plain browser dev tab falls back to a normal fetch() with the
 * File itself as the body.
 */
export async function uploadMenuItemImage(itemId: string, file: File, accessToken: string): Promise<MenuItemDto> {
  const path = `/menu/items/${itemId}/image`;

  if (isTauri()) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let result: { status: number; body: unknown };
    try {
      result = await invoke("proxy_api_upload", {
        req: { method: "POST", path, contentType: file.type, bodyBase64: bytesToBase64(bytes), accessToken },
      });
    } catch (err) {
      throw new NetworkError(err);
    }
    const body = result.body as { data?: MenuItemDto; error?: { code?: string; message?: string } } | null;
    if (result.status < 200 || result.status >= 300) {
      throw new ApiError(result.status, body?.error?.code ?? "UNKNOWN", body?.error?.message ?? "Couldn't upload the photo.");
    }
    return body!.data!;
  }

  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": file.type },
      body: file,
    });
  } catch (err) {
    throw new NetworkError(err);
  }
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(res.status, json?.error?.code ?? "UNKNOWN", json?.error?.message ?? "Couldn't upload the photo.");
  }
  return json.data as MenuItemDto;
}
