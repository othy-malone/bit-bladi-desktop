import type { PrintDocumentKind } from "@bit-bladi/types";
import { ApiError } from "../lib/apiClient";
import { usePrintDocumentQuery } from "../lib/queries";
import { ThermalDocument } from "./ThermalDocument";

const LABEL: Record<PrintDocumentKind, string> = {
  RECEIPT: "RECEIPT",
  BILL: "BILL",
  KOT: "KOT",
  ACCOUNTABILITY: "SHORTAGE FORM",
};

/**
 * Full-screen preview of one printed document (same overlay pattern as
 * PdfPreviewOverlay — the screen underneath stays exactly where it was).
 * Read-only: opening it never creates, changes or numbers anything.
 *
 * The Print button runs the document's EXISTING print action (the real
 * thermal printer, audited, with its existing permission rules — e.g. a
 * bill reprint still needs a manager and a reason), so there is no second,
 * unaudited way to print. Printing the page itself prints only the ticket.
 */
export function DocumentPreviewOverlay({
  kind,
  path,
  onBack,
  onPrint,
  printing = false,
  printMessage,
}: {
  kind: PrintDocumentKind;
  /** e.g. /documents/receipts/:id */
  path: string;
  onBack: () => void;
  /** Omit when this user may not print this document from here. */
  onPrint?: () => void;
  printing?: boolean;
  /** Result of the last print attempt, shown under the header. */
  printMessage?: { tone: "ok" | "error"; text: string } | null;
}) {
  const document = usePrintDocumentQuery(path);

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-warm-white" role="dialog" aria-label={`${LABEL[kind]} preview`}>
      <header className="flex flex-wrap items-center gap-3 border-b border-soft-sage bg-white px-4 py-3 print:hidden">
        <button
          onClick={onBack}
          aria-label="Back"
          className="-ml-2 flex min-h-11 items-center gap-1 rounded-lg px-2 text-sm font-medium text-neutral-600 transition hover:bg-black/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage-green"
        >
          <span aria-hidden="true">←</span> Back
        </button>
        <span className="rounded-md border-2 border-neutral-800 px-2.5 py-0.5 text-sm font-extrabold tracking-widest text-neutral-800">
          [ {LABEL[kind]} ]
        </span>
        {document.data?.number && <span className="font-mono text-sm text-neutral-600">{document.data.number}</span>}
        {onPrint && (
          <button
            onClick={onPrint}
            disabled={printing || !document.data}
            className="ml-auto min-h-11 rounded-lg bg-sage-green px-5 text-sm font-semibold text-white transition hover:opacity-90 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage-green"
          >
            {printing ? "Printing..." : `🖨 Print ${kind === "KOT" ? "KOT" : kind === "BILL" ? "Bill" : "Receipt"}`}
          </button>
        )}
      </header>
      {printMessage && (
        <p
          className={`px-4 py-2 text-sm print:hidden ${
            printMessage.tone === "ok" ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-700"
          }`}
          role={printMessage.tone === "error" ? "alert" : "status"}
        >
          {printMessage.text}
        </p>
      )}
      <div className="min-h-0 flex-1 overflow-auto bg-neutral-200 px-3 py-6">
        {document.isLoading && <p className="text-center text-neutral-500">Loading...</p>}
        {document.isError && (
          <p className="mx-auto max-w-sm rounded-lg bg-red-50 p-3 text-center text-sm text-red-700" role="alert">
            {document.error instanceof ApiError ? document.error.message : "Couldn't load this document."}
          </p>
        )}
        {document.data && <ThermalDocument document={document.data} />}
        <p className="mx-auto mt-3 max-w-[80mm] text-center text-xs text-neutral-500 print:hidden">
          This is exactly what prints on the 80 mm printer.
        </p>
      </div>
    </div>
  );
}
