import { ApiError } from "./apiClient";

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
 */
async function fetchPdfBlobUrl(
  path: string,
  accessToken: string,
  method: "GET" | "POST" = "GET",
  body?: unknown
): Promise<string> {
  const res = await fetch(`${API_URL}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new ApiError(res.status, body?.error?.code ?? "UNKNOWN", body?.error?.message ?? "Couldn't load the PDF");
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
 * print attempt is rejected with BILL_ALREADY_PRINTED.
 */
export function fetchBillPdf(tableId: string, accessToken: string, reprint = false): Promise<string> {
  return fetchPdfBlobUrl(`/tables/${tableId}/bill/print`, accessToken, "POST", { reprint });
}
