import { ApiError } from "./apiClient";

const API_URL = import.meta.env.VITE_API_URL ?? "http://localhost:4000/api/v1";

/**
 * These PDF endpoints require the Bearer token, so a plain <a href> can't
 * be used — we fetch as a blob instead. But `window.open()` only bypasses
 * the popup blocker when it's in the same synchronous call stack as the
 * user gesture; calling it *after* an `await fetch(...)` breaks that
 * association and gets silently blocked in Chrome. So we open the window
 * synchronously first (blank, showing nothing yet) and navigate it to the
 * blob URL once the fetch resolves.
 */
async function openPdf(
  path: string,
  accessToken: string,
  method: "GET" | "POST" = "GET",
  body?: unknown
): Promise<void> {
  const target = window.open("", "_blank", "noopener,noreferrer");
  try {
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
    const url = URL.createObjectURL(blob);
    if (target) {
      target.location.href = url;
    } else {
      // Popup blocked even for the synchronous open (e.g. blocked at the
      // browser/extension level) — fall back to opening in this tab.
      window.location.href = url;
    }
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (err) {
    target?.close();
    throw err;
  }
}

export function openReceiptPdf(receiptId: string, accessToken: string): Promise<void> {
  return openPdf(`/receipts/${receiptId}/pdf`, accessToken);
}

export function openBusinessDayPdf(businessDayId: string, accessToken: string): Promise<void> {
  return openPdf(`/business-days/${businessDayId}/pdf`, accessToken);
}

export function openShiftReportPdf(shiftId: string, accessToken: string): Promise<void> {
  return openPdf(`/shifts/${shiftId}/report/pdf`, accessToken);
}

/**
 * Marks the bill printed (or reprinted) and streams the PDF in one request
 * (see tableService.printBill) — there is deliberately no separate "fetch
 * the PDF" call. Pass `reprint: true` only after the user has confirmed the
 * "Bill already printed — print again?" dialog (§11); without it, a second
 * print attempt is rejected with BILL_ALREADY_PRINTED.
 */
export function printBillPdf(tableId: string, accessToken: string, reprint = false): Promise<void> {
  return openPdf(`/tables/${tableId}/bill/print`, accessToken, "POST", { reprint });
}
