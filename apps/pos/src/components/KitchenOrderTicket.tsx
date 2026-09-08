import type { OrderDto, TableDto } from "@bit-bladi/types";

/**
 * A KOT view-model, adapted from this app's existing OrderDto/TableDto
 * rather than a new duplicate domain type (there's no separate "kitchen
 * order ticket" concept in the data model — a KOT is just how an Order's
 * kitchen-facing fields get displayed/printed). `orderType` is always
 * "DINE_IN" today: this restaurant's order-taking flow is entirely
 * table-based (see TableOrderPage) — there is no takeaway/delivery/pickup
 * order creation anywhere in the app, and no customer-name/address field on
 * an order. The other order types are still modeled here (rather than
 * hardcoding "DINE_IN" everywhere) so a future takeaway/delivery flow has
 * one obvious place to plug into, but building that flow is a separate,
 * much larger feature and out of scope for the ticket itself.
 */
export interface KotItemView {
  id: string;
  name: string;
  quantity: number;
  /** Free text a waiter typed against this line (there's no structured modifiers list in the data model) — split into bullets by the caller/component, one per line. */
  notes: string | null;
}

export interface KotView {
  kotNumber: number;
  tableNumber: string | null;
  orderType: "DINE_IN" | "TAKEAWAY" | "DELIVERY" | "PICKUP";
  waiterName: string;
  createdAt: string;
  items: KotItemView[];
  /** Order-level kitchen note (createOrderSchema's `notes`) — distinct from each item's own note. */
  kitchenNote: string | null;
}

/** Builds a KotView straight from the order/table data TableOrderPage already has on hand — no extra fetch. */
// eslint-disable-next-line react-refresh/only-export-components -- view-model type/mapper intentionally colocated with the component that renders it
export function toKotView(order: OrderDto, table: Pick<TableDto, "number">): KotView {
  return {
    kotNumber: order.orderNumber,
    tableNumber: table.number,
    orderType: "DINE_IN",
    waiterName: order.waiterName,
    createdAt: order.createdAt,
    kitchenNote: order.notes,
    items: order.items.map((item) => ({ id: item.id, name: item.name, quantity: item.quantity, notes: item.notes })),
  };
}

function splitNoteLines(notes: string | null): string[] {
  return (notes ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function orderTypeLabel(order: KotView): string {
  switch (order.orderType) {
    case "DINE_IN":
      return "DINE-IN";
    case "TAKEAWAY":
      return "TAKEAWAY";
    case "DELIVERY":
      return "DELIVERY";
    case "PICKUP":
      return "PICKUP";
  }
}

const totalItems = (order: KotView) => order.items.reduce((sum, item) => sum + item.quantity, 0);

/**
 * Print CSS for one 80mm thermal ticket. Scoped to `.kot-print-root` via the
 * "hide everything else" technique (rather than a separate iframe/window) —
 * simplest thing that reliably prints just this component, since the
 * overlay that hosts it already covers the whole viewport. `min-height` with
 * no `max-height`/`overflow` is the one rule this component must never lose
 * (§15 of the spec this implements) — a fixed/clipped height would silently
 * cut off a large order's items.
 */
const PRINT_STYLE = `
  @media print {
    @page { size: 80mm auto; margin: 0; }
    body * { visibility: hidden; }
    .kot-print-root, .kot-print-root * { visibility: visible; }
    .kot-print-root {
      position: absolute;
      inset: 0 auto auto 0;
      margin: 0 !important;
      box-shadow: none !important;
      background: transparent !important;
      padding: 0 !important;
    }
    html, body { width: 80mm; margin: 0; padding: 0; }
    .kot-ticket {
      width: 72mm;
      min-height: 120mm;
      height: auto;
      margin: 0 auto;
      padding: 5mm;
      box-sizing: border-box;
      box-shadow: none;
    }
    * { print-color-adjust: exact; -webkit-print-color-adjust: exact; }
  }
  .kot-item, .kot-header, .kot-summary, .kot-footer {
    break-inside: avoid;
    page-break-inside: avoid;
  }
`;

/**
 * A reusable, data-driven 80mm KOT — used for preview (KotPreviewOverlay),
 * printing (window.print(), scoped by PRINT_STYLE above), and reprinting.
 * The actual auto-print-on-send path still goes through the real ESC/POS
 * printer (see apps/server/src/printing/PrinterService.ts) — this
 * component is an additive way to *see* exactly what that ticket contains,
 * and a browser-print fallback, not a replacement for that flow.
 *
 * `min-height: 120mm; height: auto` (never a fixed/max height) is load-
 * bearing: a one-item order must still read as a normal-looking ticket, and
 * a large order must be allowed to grow past 120mm rather than clip.
 */
export function KitchenOrderTicket({ order }: { order: KotView }) {
  const notes = splitNoteLines(order.kitchenNote);

  return (
    <>
      <style>{PRINT_STYLE}</style>
      <div
        className="kot-ticket mx-auto bg-white text-black shadow-md"
        style={{ width: "72mm", minHeight: "120mm", height: "auto", padding: "5mm", boxSizing: "border-box" }}
      >
        <div className="kot-header text-center">
          <p style={{ fontSize: 22, fontWeight: 800 }}>BIT BLADI</p>
          <p className="text-xs text-neutral-500">بت بلدي</p>
          <p style={{ fontSize: 15, fontWeight: 700 }}>KITCHEN ORDER</p>
        </div>

        <div className="my-2 border-t border-dashed border-black" />

        <div style={{ fontSize: 12, fontWeight: 600 }}>
          <div className="flex justify-between">
            <span>KOT #{String(order.kotNumber).padStart(5, "0")}</span>
            <span>{formatTime(order.createdAt)}</span>
          </div>
          <div className="flex justify-between font-bold">
            <span>{order.tableNumber ? `TABLE ${order.tableNumber}` : orderTypeLabel(order)}</span>
            {order.tableNumber && <span>{orderTypeLabel(order)}</span>}
          </div>
          <p>WAITER: {order.waiterName.toUpperCase()}</p>
        </div>

        <div className="my-2 border-t border-dashed border-black" />

        <div>
          {order.items.map((item) => {
            const itemNotes = splitNoteLines(item.notes);
            return (
              <div key={item.id} className="kot-item mb-2">
                <p style={{ fontSize: 16, fontWeight: 700 }}>
                  {item.quantity} &times; {item.name}
                </p>
                {itemNotes.map((line, i) => (
                  <p key={i} className="pl-4" style={{ fontSize: 12, fontWeight: 500 }}>
                    &bull; {line}
                  </p>
                ))}
              </div>
            );
          })}
        </div>

        {notes.length > 0 && (
          <>
            <div className="my-2 border-t border-dashed border-black" />
            <div>
              <p className="text-center" style={{ fontSize: 14, fontWeight: 700 }}>
                SPECIAL NOTE
              </p>
              <div className="my-1 border-t border-dashed border-black" />
              {notes.map((line, i) => (
                <p key={i} style={{ fontSize: 14, fontWeight: 700 }}>
                  {line}
                </p>
              ))}
            </div>
          </>
        )}

        <div className="my-2 border-t border-dashed border-black" />
        <div className="kot-summary">
          <p style={{ fontSize: 12, fontWeight: 700 }}>TOTAL ITEMS: {totalItems(order)}</p>
        </div>
        <div className="my-2 border-t border-dashed border-black" />

        <div className="kot-footer text-center">
          <p style={{ fontSize: 14, fontWeight: 700 }}>KITCHEN</p>
        </div>
      </div>
    </>
  );
}
