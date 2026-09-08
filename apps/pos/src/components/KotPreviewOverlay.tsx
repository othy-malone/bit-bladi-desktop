import { KitchenOrderTicket, type KotView } from "./KitchenOrderTicket";

/**
 * Same full-screen-overlay-not-a-route pattern as PdfPreviewOverlay (§
 * global navigation fix) — the screen underneath stays mounted exactly
 * where the user left it. Unlike a bill/receipt/report, a KOT has no PDF at
 * all (it only ever existed as raw ESC/POS bytes sent straight to the
 * kitchen printer — "the kitchen has no screen", see kitchenService.ts), so
 * this renders the same KitchenOrderTicket component live in the DOM
 * instead of an iframe'd blob URL, and "print" is a real `window.print()`
 * scoped to just the ticket (see KitchenOrderTicket's PRINT_STYLE) rather
 * than a fetched document.
 */
export function KotPreviewOverlay({ order, onBack }: { order: KotView; onBack: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-warm-white">
      <header className="flex items-center gap-3 border-b border-soft-sage bg-white px-4 py-3">
        <button
          onClick={onBack}
          aria-label="Back"
          className="flex min-h-11 items-center gap-1 rounded-lg px-2 -ml-2 text-sm font-medium text-neutral-600 transition hover:bg-black/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage-green"
        >
          <span aria-hidden="true">←</span> Back
        </button>
        <span className="font-semibold text-sage-green">BIT BLADI</span>
        <span className="text-neutral-400">/</span>
        <span className="font-medium text-neutral-700">KOT Preview</span>
        <button
          onClick={() => window.print()}
          className="ml-auto min-h-11 rounded-lg bg-sage-green px-4 text-sm font-medium text-white transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage-green"
        >
          🖨 Print KOT
        </button>
      </header>
      <div className="min-h-0 flex-1 overflow-auto bg-neutral-200 py-6">
        <KitchenOrderTicket order={order} />
      </div>
    </div>
  );
}
