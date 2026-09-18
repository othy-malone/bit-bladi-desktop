import { useEffect, useMemo, useReducer, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { MAX_ORDER_ITEM_QUANTITY, formatMoney, hasPermission, moneyToDisplayNumber } from "@bit-bladi/types";
import type { ActiveSessionDto, MenuItemDto, OrderDto } from "@bit-bladi/types";
import type { OnlineOrderDetailsInput } from "@bit-bladi/validation";
import { Button, StatusBadge } from "@bit-bladi/ui";
import { PageContainer } from "../components/PageContainer";
import { CategoryGlyph } from "../components/CategoryGlyph";
import { MenuItemImage } from "../components/MenuItemImage";
import { usePageHeader } from "../lib/PageHeaderContext";
import { useAuth } from "../lib/AuthContext";
import {
  useCreateOrderMutation,
  useMenuAvailabilityQuery,
  useMenuQuery,
  usePrintBillMutation,
  usePrintOnlineOrderBillMutation,
  useRetryKotPrintMutation,
  useUpdateOnlineOrderMutation,
} from "../lib/queries";
import { useOrderScreen, useOrderTarget } from "../lib/useOrderTarget";
import { useSocket } from "../lib/useSocket";
import { useRequestCancellationMutation } from "../lib/managerQueries";
import { cartReducer, type CartLine } from "../lib/cartReducer";
import { ApiError } from "../lib/apiClient";
import { DocumentPreviewOverlay } from "../components/DocumentPreviewOverlay";

const NON_CANCELLABLE_STATUSES = new Set(["CANCEL_REQUESTED", "CANCELLED", "VOIDED", "PAID"]);

// An unsent cart survives an idle sign-out or a refresh — for the same
// person at the same table only (keyed by user id), cleared once it's sent.
// sessionStorage can be unavailable (private window, blocked storage): the
// cart then simply starts empty, as it always did.
function loadCart(key: string | null): CartLine[] {
  if (!key) return [];
  try {
    const parsed: unknown = JSON.parse(sessionStorage.getItem(key) ?? "[]");
    return Array.isArray(parsed) ? (parsed as CartLine[]) : [];
  } catch {
    return [];
  }
}

function saveCart(key: string | null, cart: CartLine[]) {
  if (!key) return;
  try {
    if (cart.length > 0) sessionStorage.setItem(key, JSON.stringify(cart));
    else sessionStorage.removeItem(key);
  } catch {
    // storage unavailable — nothing to keep
  }
}
const ALL_CATEGORIES = "all";

function TrashIcon({ className = "" }: { className?: string }) {
  return (
    <svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className={className}>
      <path d="M4 7h16M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2m-9 0 1 12a2 2 0 0 0 2 2h4a2 2 0 0 0 2-2l1-12" />
    </svg>
  );
}

/**
 * Surfaces the KOT print outcome per order (§ automatic KOT printing) —
 * "printed successfully" when it went through, or "KOT PRINT FAILED" with a
 * Retry action when it didn't. Retrying re-sends the *existing* KOT (see
 * kitchenService.retryPrint) — it never creates another order or KOT.
 */
function KotPrintStatus({
  order,
  canRetry,
  onPreview,
}: {
  order: OrderDto;
  canRetry: boolean;
  onPreview: () => void;
}) {
  const retryPrint = useRetryKotPrintMutation();

  const previewLink = order.kitchenOrderId ? (
    <button className="text-xs text-neutral-500 underline hover:text-sage-green" onClick={onPreview}>
      Preview KOT
    </button>
  ) : null;

  if (order.kotPrintedAt) {
    return (
      <div className="flex items-center gap-2">
        <p className="text-xs text-emerald-700">KOT #{order.orderNumber} printed successfully.</p>
        {previewLink}
      </div>
    );
  }

  if (order.kotPrintFailedAt && order.kitchenOrderId) {
    return (
      <div>
        <div className="flex items-center gap-2">
          <p className="text-xs font-medium text-red-600">
            KOT PRINT FAILED
            {order.kotPrintFailReason && (
              <span className="font-normal text-red-500"> — {order.kotPrintFailReason}</span>
            )}
          </p>
          {previewLink}
          {canRetry && (
            <button
              className="text-xs text-sage-green underline disabled:text-neutral-300"
              disabled={retryPrint.isPending}
              onClick={() => {
                retryPrint.reset();
                retryPrint.mutate(order.kitchenOrderId!);
              }}
            >
              {retryPrint.isPending ? "Retrying..." : "RETRY KOT"}
            </button>
          )}
        </div>
        {/* A real request failure (network drop, 403/404) is distinct from
            the printer-level failure above (which always gets a 200 with
            the outcome recorded in the order) -- without this, retrying
            during e.g. a dropped connection to the app's own API silently
            did nothing visible beyond the button's own pending flicker. */}
        {retryPrint.isError && (
          <p className="mt-1 text-xs text-red-500" role="alert">
            {retryPrint.error instanceof ApiError
              ? retryPrint.error.message
              : "Couldn't reach the POS service. Try again."}
          </p>
        )}
      </div>
    );
  }

  return null;
}

/**
 * [ KOT ] preview for one order. Its Print button follows the same rule as
 * RETRY KOT: only a KOT whose print failed is sent again — a KOT the kitchen
 * already has is never duplicated from a preview.
 */
function KotPreview({ order, canRetry, onBack }: { order: OrderDto; canRetry: boolean; onBack: () => void }) {
  const retryPrint = useRetryKotPrintMutation();
  const printFailed = Boolean(order.kotPrintFailedAt) && !order.kotPrintedAt;
  const resent = retryPrint.data && !retryPrint.data.printFailedAt;

  const message = retryPrint.isError
    ? { tone: "error" as const, text: retryPrint.error instanceof ApiError ? retryPrint.error.message : "Couldn't reach the POS service. Try again." }
    : retryPrint.data
      ? resent
        ? { tone: "ok" as const, text: "KOT sent to the kitchen printer." }
        : { tone: "error" as const, text: `KOT PRINT FAILED — ${retryPrint.data.printFailReason ?? "check the kitchen printer"}` }
      : null;

  return (
    <DocumentPreviewOverlay
      kind="KOT"
      path={`/documents/kots/${order.kitchenOrderId}`}
      onBack={onBack}
      onPrint={canRetry && printFailed && !resent ? () => retryPrint.mutate(order.kitchenOrderId!) : undefined}
      printing={retryPrint.isPending}
      printMessage={message}
    />
  );
}

/** Cancellation is manager-side only — a manager cancels the order directly, no separate approval step. */
function CancelControl({ orderId, onCancelled }: { orderId: string; onCancelled: () => void }) {
  const cancelOrder = useRequestCancellationMutation();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");

  if (!open) {
    return (
      <button className="text-xs text-red-600 underline" onClick={() => setOpen(true)}>
        Cancel order
      </button>
    );
  }

  return (
    <div className="mt-1 rounded-md bg-red-50 p-2 text-xs">
      <input
        placeholder="Reason (e.g. customer changed order)"
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        className="mb-1 w-full rounded border border-soft-sage px-1 py-0.5"
      />
      <div className="flex gap-2">
        <button
          className="text-red-700 underline"
          disabled={!reason.trim() || cancelOrder.isPending}
          onClick={() =>
            cancelOrder.mutate(
              { orderId, input: { reason: reason.trim() } },
              {
                onSuccess: () => {
                  setOpen(false);
                  onCancelled();
                },
              }
            )
          }
        >
          Confirm cancellation
        </button>
        <button className="text-neutral-500 underline" onClick={() => setOpen(false)}>
          Back
        </button>
      </div>
      {cancelOrder.isError && (
        <p className="mt-1 text-red-700">
          {cancelOrder.error instanceof ApiError ? cancelOrder.error.message : "Couldn't cancel the order."}
        </p>
      )}
    </div>
  );
}

const BILL_REPRINT_REASONS = [
  "Original bill damaged",
  "Printer problem",
  "Customer requested another copy",
  "Bill was misplaced",
  "Duplicate copy required",
  "Other",
] as const;

/**
 * Reprinting is manager/owner-only and always requires a reason (§ product
 * decision 2026-09-08) — this is the reason prompt, shown inline right
 * under the "Reprint Bill" trigger rather than a separate route/overlay,
 * matching CancelControl's existing expand-in-place pattern elsewhere on
 * this page. A preset list covers the common cases; "Other" reveals a free
 * text field, and the confirm button stays disabled until there's a real
 * reason either way — the backend enforces this too, but there's no reason
 * to make the manager find that out from an error.
 */
function BillReprintPanel({
  isPending,
  error,
  onCancel,
  onConfirm,
}: {
  isPending: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: (reason: string) => void;
}) {
  const [selected, setSelected] = useState<(typeof BILL_REPRINT_REASONS)[number]>(BILL_REPRINT_REASONS[0]);
  const [customReason, setCustomReason] = useState("");
  const reason = selected === "Other" ? customReason.trim() : selected;
  const isValid = reason.length >= 3;

  return (
    <div className="mt-2 rounded-md border border-blush bg-blush/40 p-3 text-xs">
      <p className="mb-2 font-medium text-neutral-700">Reason for reprinting the bill</p>
      <select
        value={selected}
        onChange={(e) => setSelected(e.target.value as (typeof BILL_REPRINT_REASONS)[number])}
        disabled={isPending}
        className="mb-2 w-full rounded border border-soft-sage bg-white px-2 py-1.5"
      >
        {BILL_REPRINT_REASONS.map((r) => (
          <option key={r} value={r}>
            {r}
          </option>
        ))}
      </select>
      {selected === "Other" && (
        <input
          autoFocus
          placeholder="Explain why"
          value={customReason}
          onChange={(e) => setCustomReason(e.target.value)}
          disabled={isPending}
          className="mb-2 w-full rounded border border-soft-sage px-2 py-1"
        />
      )}
      <div className="flex gap-3">
        <button
          className="font-medium text-burgundy underline disabled:text-neutral-300"
          disabled={!isValid || isPending}
          onClick={() => onConfirm(reason)}
        >
          {isPending ? "Reprinting..." : "Confirm Reprint"}
        </button>
        <button className="text-neutral-500 underline disabled:text-neutral-300" onClick={onCancel} disabled={isPending}>
          Cancel
        </button>
      </div>
      {error && (
        <p className="mt-2 text-red-700" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * Owns both "not printed yet" and "already printed" states in one
 * persistently-mounted component, instead of the caller switching between
 * two entirely separate components based on `billPrintedAt` alone.
 *
 * Prints straight to the configured printer — same one-press flow as a
 * KOT, no PDF preview step (§ product decision 2026-09-09). Status is read
 * directly from server state (`billPrintedAt`/`billPrintFailedAt`/
 * `billPrintFailReason`, refreshed by the mutation's own `onSuccess`
 * writing the same table cache key this reads from), matching
 * KotPrintStatus's honest-fail pattern rather than tracking a separate
 * local "did my own request succeed" flag — the old PDF-based version had
 * to do that because a *different* attempt's PDF fetch could still be in
 * flight when a stale refetch flipped `billPrintedAt`; direct printing
 * doesn't have that failure mode, the mutation and the table state update
 * together.
 *
 * Reprinting (§ product decision 2026-09-08) is a deliberately separate
 * branch below, not folded into the same generic printing/error UI as the
 * first print — it needs its own permission gate (`canReprint`) and always
 * needs a reason collected *before* the request is even made, which the
 * plain "click to print" flow above never did and still doesn't need to.
 */
function PrintBillControl({
  target,
  billDocumentPath,
  billPrintedAt,
  billPrintedByName,
  billPrintFailedAt,
  billPrintFailReason,
  canSettle,
  canReprint,
  onSettle,
}: {
  /** Which bill to print — a dine-in table, or one online order by session. */
  target: { tableId: string } | { sessionId: string };
  billDocumentPath: string;
  billPrintedAt: string | null;
  billPrintedByName: string | null;
  billPrintFailedAt: string | null;
  billPrintFailReason: string | null;
  canSettle: boolean;
  canReprint: boolean;
  onSettle: () => void;
}) {
  // Two mutations, one of which is used — a table's Print Bill and an online
  // order's are the same audited server action reached by two routes
  // (tableService.printBill / printBillForSession), so the screen picks the
  // matching one and everything below stays identical.
  const printTableBill = usePrintBillMutation();
  const printOnlineBill = usePrintOnlineOrderBillMutation();
  const printBill = "sessionId" in target ? printOnlineBill : printTableBill;
  const [showReprintPanel, setShowReprintPanel] = useState(false);
  const [showPreview, setShowPreview] = useState(false);

  function handlePrint(reprint: boolean, reason?: string) {
    const done = { onSuccess: () => setShowReprintPanel(false) };
    if ("sessionId" in target) printOnlineBill.mutate({ sessionId: target.sessionId, reprint, reason }, done);
    else printTableBill.mutate({ tableId: target.tableId, reprint, reason }, done);
  }

  const requestError = printBill.isError
    ? printBill.error instanceof ApiError
      ? printBill.error.message
      : "Couldn't reach the printer. Please try again."
    : null;

  const previewLink = (
    <button
      className="text-xs text-neutral-500 underline hover:text-sage-green"
      onClick={() => {
        printBill.reset();
        setShowPreview(true);
      }}
    >
      Preview Bill
    </button>
  );

  // [ BILL ] preview: every order on the table in one bill with one total.
  // Its Print button is the plain first print only — once printed, a
  // reprint still goes through the manager's reason panel below.
  const preview = showPreview && (
    <DocumentPreviewOverlay
      kind="BILL"
      path={billDocumentPath}
      onBack={() => setShowPreview(false)}
      onPrint={billPrintedAt ? undefined : () => handlePrint(false)}
      printing={printBill.isPending}
      printMessage={
        requestError
          ? { tone: "error", text: requestError }
          : printBill.data
            ? printBill.data.success
              ? { tone: "ok", text: "Bill sent to the printer." }
              : { tone: "error", text: `PRINT FAILED — ${printBill.data.reason ?? "check the printer"}` }
            : null
      }
    />
  );

  // The bill isn't printed yet — the plain, unrestricted first-print flow.
  if (!billPrintedAt) {
    return (
      <div>
        <Button variant="secondary" className="w-full" onClick={() => handlePrint(false)} disabled={printBill.isPending}>
          {printBill.isPending ? "Printing..." : "Print Bill"}
        </Button>
        <div className="mt-1 text-center">{previewLink}</div>
        {requestError && !showPreview && (
          <p className="mt-2 text-sm text-red-700" role="alert">
            {requestError}
          </p>
        )}
        {preview}
      </div>
    );
  }

  // Bill printing has been attempted — locked summary, honest print
  // status, settle link, and (manager/owner only) a reprint/retry action.
  const printFailed = billPrintFailedAt !== null;

  return (
    <div>
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="text-xs text-neutral-500">
            Bill printed by {billPrintedByName}
            {!canSettle && " — take it to the cashier to pay."}
          </p>
          {printFailed && (
            <p className="text-xs font-medium text-red-600">
              PRINT FAILED{billPrintFailReason ? ` — ${billPrintFailReason}` : ""}
            </p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-3">
          {previewLink}
          {canReprint && !showReprintPanel && (
            <button className="text-xs text-neutral-500 underline" onClick={() => setShowReprintPanel(true)}>
              {printFailed ? "Retry Print" : "Reprint Bill"}
            </button>
          )}
          {canSettle && (
            <button className="text-sm font-medium text-sage-green underline" onClick={onSettle}>
              Settle Bill →
            </button>
          )}
        </div>
      </div>
      {canReprint && showReprintPanel && (
        <BillReprintPanel
          isPending={printBill.isPending}
          error={requestError}
          onCancel={() => setShowReprintPanel(false)}
          onConfirm={(reason) => handlePrint(true, reason)}
        />
      )}
      {preview}
    </div>
  );
}

/**
 * The optional online-order customer details, on the session itself.
 *
 * Every field is optional and nothing here can change what is owed, so it
 * stays editable after the bill is printed — the bill lock exists to stop
 * the money changing (§ bill lock), and a rider's name is not money.
 *
 * Before the session exists (NEW_ONLINE) there is nothing to save to yet, so
 * the fields are held as a draft and travel with the first order. Once it
 * exists they are saved with an explicit Save, so a half-typed phone number
 * is never written on every keystroke.
 */
function OnlineDetailsPanel({
  sessionId,
  session,
  draft,
  onDraftChange,
  canEdit,
}: {
  sessionId: string | null;
  session: ActiveSessionDto | null;
  draft: OnlineOrderDetailsInput;
  onDraftChange: (details: OnlineOrderDetailsInput) => void;
  canEdit: boolean;
}) {
  const updateOnlineOrder = useUpdateOnlineOrderMutation();
  const [open, setOpen] = useState(!sessionId);

  // Saved values win once the session exists; the draft is only the
  // not-yet-created case.
  const value: OnlineOrderDetailsInput = sessionId
    ? {
        customerName: draft.customerName ?? session?.customerName ?? undefined,
        customerPhone: draft.customerPhone ?? session?.customerPhone ?? undefined,
        deliveryAddress: draft.deliveryAddress ?? session?.deliveryAddress ?? undefined,
        riderInfo: draft.riderInfo ?? session?.riderInfo ?? undefined,
        deliveryNotes: draft.deliveryNotes ?? session?.deliveryNotes ?? undefined,
      }
    : draft;

  const fields: { key: keyof OnlineOrderDetailsInput; label: string; type?: string }[] = [
    { key: "customerName", label: "Customer name" },
    { key: "customerPhone", label: "Phone", type: "tel" },
    { key: "deliveryAddress", label: "Delivery address" },
    { key: "riderInfo", label: "Rider" },
    { key: "deliveryNotes", label: "Notes" },
  ];

  const summary = [value.customerName, value.customerPhone, value.deliveryAddress]
    .filter(Boolean)
    .join(" · ");

  if (!open) {
    return (
      <div className="mb-4 flex items-center justify-between gap-3 rounded-lg border border-soft-sage bg-white p-3 text-sm shadow-sm">
        <span className="truncate text-neutral-600">{summary || "No customer details (optional)"}</span>
        {canEdit && (
          <button className="shrink-0 text-sage-green underline" onClick={() => setOpen(true)}>
            {summary ? "Edit" : "Add details"}
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="mb-4 rounded-lg border border-soft-sage bg-white p-4 shadow-sm">
      <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-neutral-500">
        Customer details (optional)
      </h2>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {fields.map((field) => (
          <label key={field.key} className="text-sm">
            <span className="mb-1 block text-neutral-500">{field.label}</span>
            <input
              type={field.type ?? "text"}
              value={value[field.key] ?? ""}
              disabled={!canEdit}
              onChange={(e) =>
                onDraftChange({ ...value, ...({ [field.key]: e.target.value } as OnlineOrderDetailsInput) })
              }
              className="min-h-11 w-full rounded-lg border border-soft-sage px-3 py-2 focus:outline-none focus:ring-2 focus:ring-sage-green disabled:bg-neutral-50"
            />
          </label>
        ))}
      </div>
      <div className="mt-3 flex items-center gap-3">
        {sessionId && canEdit && (
          <Button
            variant="secondary"
            disabled={updateOnlineOrder.isPending}
            onClick={() =>
              updateOnlineOrder.mutate({ sessionId, details: value }, { onSuccess: () => setOpen(false) })
            }
          >
            {updateOnlineOrder.isPending ? "Saving..." : "Save details"}
          </Button>
        )}
        <button className="text-sm text-neutral-500 underline" onClick={() => setOpen(false)}>
          {sessionId ? "Close" : "Done"}
        </button>
      </div>
      {updateOnlineOrder.isError && (
        <p className="mt-2 text-sm text-red-700" role="alert">
          {updateOnlineOrder.error instanceof ApiError
            ? updateOnlineOrder.error.message
            : "Couldn't save the details."}
        </p>
      )}
    </div>
  );
}

export function TableOrderPage() {
  // One screen, three targets: a dine-in table, an existing online order, or
  // an online order about to be created by this very order (see
  // useOrderTarget). Everything below reads `screen`, never the route.
  const target = useOrderTarget();
  const screen = useOrderScreen(target);
  const navigate = useNavigate();
  const { user } = useAuth();
  const canCancel = user?.role === "MANAGER" || user?.role === "OWNER";
  // Matches ROLE_PERMISSIONS.CREATE_ORDER server-side — a cashier hitting
  // "Send Order" always got a 403, but the cart/menu UI never reflected that.
  const canOrder = user?.role === "MANAGER" || user?.role === "OWNER" || user?.role === "WAITER";
  // A waiter prints the bill and hands it to the customer, who pays at the
  // cashier — matches ROLE_PERMISSIONS.SETTLE_PAYMENT server-side, which a
  // waiter now gets a 403 from regardless of what this page shows them.
  const canSettle = hasPermission(user?.role, "SETTLE_PAYMENT");
  const menu = useMenuQuery();
  const availability = useMenuAvailabilityQuery(canOrder);
  const createOrder = useCreateOrderMutation();
  const queryClient = useQueryClient();
  // A sale on another waiter's tablet, a manager restocking, or a
  // cancellation all move stock — refresh OUT OF STOCK state the instant it
  // happens. The queries' own polling is the fallback when the socket is down.
  const socket = useSocket();
  useEffect(() => {
    if (!socket) return;
    const refresh = () => queryClient.invalidateQueries({ queryKey: ["menu"] });
    socket.on("stock.changed", refresh);
    socket.on("order.created", refresh);
    return () => {
      socket.off("stock.changed", refresh);
      socket.off("order.created", refresh);
    };
  }, [socket, queryClient]);
  const [stockNotice, setStockNotice] = useState<string | null>(null);

  // One cart per person per target. The new-online cart has its own key, so
  // a half-built order survives a refresh — and the moment it is sent the
  // screen moves to the created session, whose key is different, which is
  // exactly what leaves the "new" cart empty for the next one.
  const cartScope =
    target?.mode === "TABLE"
      ? target.tableId
      : target?.mode === "ONLINE"
        ? `online.${target.sessionId}`
        : target
          ? "online.new"
          : null;
  const cartKey = user && cartScope ? `bitbladi.cart.${user.id}.${cartScope}` : null;
  const [cart, dispatch] = useReducer(cartReducer, cartKey, loadCart);
  useEffect(() => {
    saveCart(cartKey, cart);
  }, [cartKey, cart]);
  const [onlineDraft, setOnlineDraft] = useState<OnlineOrderDetailsInput>({});

  /**
   * Re-reads whichever session this screen is showing. A table lives in the
   * tables cache and an online order in the online-orders cache, so the
   * refresh after a cancellation has to follow the target rather than assume
   * a table.
   */
  function refreshScreen() {
    if (target?.mode === "TABLE") queryClient.invalidateQueries({ queryKey: ["tables", target.tableId] });
    else queryClient.invalidateQueries({ queryKey: ["online-orders"] });
  }
  const [search, setSearch] = useState("");
  const [selectedCategory, setSelectedCategory] = useState<string>(ALL_CATEGORIES);
  const [justSentOrder, setJustSentOrder] = useState<OrderDto | null>(null);
  const [previewOrder, setPreviewOrder] = useState<OrderDto | null>(null);
  const [kitchenNote, setKitchenNote] = useState("");
  // The note field starts collapsed behind an "+ Add note" link — a cart
  // line only needs it expanded once someone's actually added a note, or
  // just tapped the link to write one.
  const [openNoteLines, setOpenNoteLines] = useState<Set<string>>(new Set());

  // Tabs come straight from the backend's category records (CategoryDto[])
  // — never hardcoded — so adding/renaming a category in Menu Management
  // shows up here with no frontend change.
  const categoryTabs = useMemo(() => (menu.data ?? []).map((c) => ({ id: c.id, name: c.name })), [menu.data]);

  // Cart lines only carry name/price/quantity (§ cartReducer) — this looks
  // up each line's photo/category by id so the cart panel can show the same
  // thumbnail as the menu card it was added from, without duplicating image
  // data into cart state.
  const menuItemLookup = useMemo(() => {
    const map = new Map<string, { imageUrl: string | null; categoryName: string }>();
    for (const category of menu.data ?? []) {
      for (const item of category.items) {
        map.set(item.id, { imageUrl: item.imageUrl, categoryName: category.name });
      }
    }
    return map;
  }, [menu.data]);

  // Sellable count per stock-tracked dish; a dish missing from both sources
  // doesn't track stock (unlimited). The live availability endpoint wins;
  // the menu's own isOutOfStock flag covers the moment before it loads.
  const availableById = useMemo(() => {
    const map = new Map<string, number>();
    for (const category of menu.data ?? []) {
      for (const item of category.items) {
        if (item.isOutOfStock) map.set(item.id, 0);
      }
    }
    for (const row of availability.data ?? []) map.set(row.menuItemId, row.availableQuantity);
    return map;
  }, [menu.data, availability.data]);

  const filteredCategories = useMemo(() => {
    if (!menu.data) return [];
    const query = search.trim().toLowerCase();
    return menu.data
      .filter((category) => selectedCategory === ALL_CATEGORIES || category.id === selectedCategory)
      .map((category) => ({
        ...category,
        items: category.items.filter(
          (item) => item.isAvailable && item.name.toLowerCase().includes(query)
        ),
      }))
      .filter((category) => category.items.length > 0);
  }, [menu.data, search, selectedCategory]);

  const cartTotal = cart.reduce((sum, line) => sum + moneyToDisplayNumber(line.price) * line.quantity, 0);

  /** null = not stock-tracked, never runs out. */
  function availableQty(menuItemId: string): number | null {
    return availableById.has(menuItemId) ? availableById.get(menuItemId)! : null;
  }

  /**
   * Checked when an item is added (and again, authoritatively, by the
   * server on Send): an out-of-stock dish can't go in the cart, and the
   * cart can't hold more than is left.
   */
  function tryAdd(item: MenuItemDto) {
    const available = availableQty(item.id);
    const inCart = cart.find((line) => line.menuItemId === item.id)?.quantity ?? 0;
    if (available !== null && available < 1) {
      setStockNotice(`${item.name} is out of stock.`);
      return;
    }
    if (available !== null && inCart >= available) {
      setStockNotice(`Only ${available} ${item.name} left — this order already has ${inCart}.`);
      return;
    }
    if (inCart >= MAX_ORDER_ITEM_QUANTITY) {
      setStockNotice(`Up to ${MAX_ORDER_ITEM_QUANTITY} of one item per order.`);
      return;
    }
    setStockNotice(null);
    dispatch({ type: "add", item });
  }

  function tryIncrement(menuItemId: string, name: string, quantity: number) {
    if (quantity >= MAX_ORDER_ITEM_QUANTITY) {
      setStockNotice(`Up to ${MAX_ORDER_ITEM_QUANTITY} of one item per order.`);
      return;
    }
    const available = availableQty(menuItemId);
    if (available !== null && quantity >= available) {
      setStockNotice(available < 1 ? `${name} is out of stock.` : `Only ${available} ${name} left.`);
      return;
    }
    setStockNotice(null);
    dispatch({ type: "increment", menuItemId });
  }

  // Stock can run out after an item went into the cart (another waiter sold
  // the last one) — the cart says so, and Send stays disabled until fixed.
  const cartStockProblems = cart.flatMap((line) => {
    const available = availableQty(line.menuItemId);
    if (available === null || line.quantity <= available) return [];
    return [
      available < 1
        ? `${line.name} is out of stock.`
        : `Only ${available} ${line.name} left — the order has ${line.quantity}.`,
    ];
  });

  async function handleSendOrder() {
    if (!target) return;
    setJustSentOrder(null);
    try {
      const result = await createOrder.mutateAsync({
        // Exactly one of the three, decided by which screen this is (see
        // createOrderSchema, which rejects any other combination).
        ...(target.mode === "TABLE"
          ? { tableId: target.tableId }
          : target.mode === "ONLINE"
            ? { tableSessionId: target.sessionId }
            : { orderType: "ONLINE" as const, onlineDetails: onlineDraft }),
        items: cart.map((line) => ({
          menuItemId: line.menuItemId,
          quantity: line.quantity,
          notes: line.notes || undefined,
        })),
        notes: kitchenNote.trim() || undefined,
        idempotencyKey: crypto.randomUUID(),
      });
      dispatch({ type: "clear" });
      setKitchenNote("");
      setJustSentOrder(result.order);
      // A brand-new online order only gets its session id from this response
      // — move onto that order's own screen so the next round, the bill and
      // the settle button all act on it rather than opening a second one.
      if (target.mode === "NEW_ONLINE") {
        navigate(`/online/${result.tableSessionId}`, { replace: true });
      }
    } catch (err) {
      // Error text is surfaced below via createOrder.error. If the server
      // refused for stock, this screen's picture of stock is stale — refresh it.
      if (err instanceof ApiError && err.code === "OUT_OF_STOCK") {
        queryClient.invalidateQueries({ queryKey: ["menu"] });
      }
    }
  }

  usePageHeader(
    screen.heading ? (
      <>
        <span className="text-neutral-400">/</span>
        <span className="font-medium text-neutral-700">{screen.heading}</span>
        {screen.tableStatus && <StatusBadge status={screen.tableStatus} />}
      </>
    ) : null
  );

  if (screen.isLoading || menu.isLoading) {
    return <p className="p-6 text-neutral-500">Loading...</p>;
  }

  if (screen.isError || !target) {
    return (
      <p className="p-6 text-red-700" role="alert">
        Couldn't load this {screen.isOnline ? "online order" : "table"}.{" "}
        <button className="underline" onClick={() => navigate("/")}>
          Back to tables
        </button>
      </p>
    );
  }

  const existingOrders = screen.session?.orders ?? [];
  // The bill lock (§ product decision 2026-09-08): once the bill is
  // printed, the order is locked — no more items, regardless of role. This
  // is purely UX; the actual enforcement is server-side (orderService
  // rejects with 409 either way), but hiding the add-item UI here means
  // nobody has to hit that error to find out. Comes straight from the
  // table/session the backend already returns — never local/browser state,
  // so it survives a refresh, a logout/login, or a different device
  // entirely without any extra work.
  const isLocked = Boolean(screen.session?.billPrintedAt);

  return (
    <PageContainer wide>
      <button className="mb-4 text-sm font-medium text-sage-green underline" onClick={() => navigate(screen.backPath)}>
        ← Back
      </button>

      {screen.isOnline && (
        <OnlineDetailsPanel
          sessionId={target.mode === "ONLINE" ? target.sessionId : null}
          session={screen.session}
          draft={onlineDraft}
          onDraftChange={setOnlineDraft}
          canEdit={canOrder}
        />
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
        <section className="min-w-0">
          {existingOrders.length > 0 && (
            <div className="mb-6 space-y-2">
              <h2 className="text-sm font-semibold uppercase tracking-wide text-neutral-500">
                Already sent
              </h2>
              {existingOrders.map((order) => (
                <div key={order.id} className="rounded-lg border border-soft-sage bg-white shadow-sm p-3 text-sm">
                  <div className="mb-1 flex items-center justify-between">
                    <span className="font-medium">Order #{order.orderNumber}</span>
                    <StatusBadge status={order.status} />
                  </div>
                  <ul className="text-neutral-600">
                    {order.items.map((item) => (
                      <li key={item.id}>
                        {item.quantity} × {item.name}
                        {item.notes ? ` (${item.notes})` : ""}
                      </li>
                    ))}
                  </ul>
                  <div className="mt-1">
                    <KotPrintStatus order={order} canRetry={canOrder} onPreview={() => setPreviewOrder(order)} />
                  </div>
                  <div className="mt-1 flex items-center justify-between">
                    <div>
                      {canCancel && !NON_CANCELLABLE_STATUSES.has(order.status) && (
                        <CancelControl orderId={order.id} onCancelled={refreshScreen} />
                      )}
                    </div>
                    <div className="text-right font-medium text-neutral-600">{formatMoney(order.total)}</div>
                  </div>
                </div>
              ))}

              <PrintBillControl
                target={screen.printTarget!}
                billDocumentPath={screen.billDocumentPath!}
                billPrintedAt={screen.session?.billPrintedAt ?? null}
                billPrintedByName={screen.session?.billPrintedByName ?? null}
                billPrintFailedAt={screen.session?.billPrintFailedAt ?? null}
                billPrintFailReason={screen.session?.billPrintFailReason ?? null}
                canSettle={canSettle}
                canReprint={hasPermission(user?.role, "BILL_REPRINT")}
                onSettle={() => navigate(screen.settlePath!)}
              />
            </div>
          )}

          {canOrder && isLocked && (
            <div className="rounded-lg border border-blush bg-blush/40 p-4 text-sm">
              <p className="font-semibold text-burgundy">Bill printed — Order locked</p>
              <p className="mt-1 text-neutral-600">
                The bill has already been printed for this {screen.isOnline ? "online order" : "table"}. Items
                can no longer be added or changed through the normal order screen.
              </p>
            </div>
          )}

          {canOrder && !isLocked && (
            <div className="flex gap-4">
              {/* Sticky category rail — wide screens only; the pill row
                  below covers narrow screens instead of this scrolling
                  under an arrow control. */}
              <nav
                className="hidden w-36 shrink-0 flex-col gap-1 lg:sticky lg:top-4 lg:flex lg:self-start"
                aria-label="Menu categories"
              >
                <span className="px-2 pb-1 text-[11px] font-semibold uppercase tracking-wide text-neutral-400">
                  Categories
                </span>
                <button
                  type="button"
                  onClick={() => setSelectedCategory(ALL_CATEGORIES)}
                  className={`rounded-lg px-2.5 py-2 text-left text-sm font-medium transition ${
                    selectedCategory === ALL_CATEGORIES
                      ? "border border-soft-sage bg-white shadow-sm text-neutral-800"
                      : "border border-transparent text-neutral-500 hover:bg-white"
                  }`}
                >
                  All items
                </button>
                {categoryTabs.map((category) => (
                  <button
                    key={category.id}
                    type="button"
                    onClick={() => setSelectedCategory(category.id)}
                    className={`flex items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm font-medium transition ${
                      selectedCategory === category.id
                        ? "border border-soft-sage bg-white shadow-sm text-neutral-800"
                        : "border border-transparent text-neutral-500 hover:bg-white"
                    }`}
                  >
                    <CategoryGlyph
                      name={category.name}
                      className={selectedCategory === category.id ? "shrink-0 text-sage-green" : "shrink-0 text-neutral-400"}
                    />
                    {category.name}
                  </button>
                ))}
              </nav>

              <div className="min-w-0 flex-1">
                <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-neutral-500">Menu</h2>

                {stockNotice && (
                  <div
                    className="mb-3 flex items-start justify-between gap-3 rounded-lg border border-red-300 bg-red-50 px-3 py-2.5 text-sm font-semibold text-red-800"
                    role="alert"
                  >
                    <span>{stockNotice}</span>
                    <button
                      className="shrink-0 text-xs font-medium text-red-700 underline"
                      onClick={() => setStockNotice(null)}
                    >
                      Dismiss
                    </button>
                  </div>
                )}

                {/* Same category list, as a natural-scroll pill row — narrow
                    screens only, no visible scroll arrows. */}
                <div
                  className="mb-3 flex gap-2 overflow-x-auto pb-1 lg:hidden"
                  role="tablist"
                  aria-label="Menu categories"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={selectedCategory === ALL_CATEGORIES}
                    onClick={() => setSelectedCategory(ALL_CATEGORIES)}
                    className={`min-h-11 shrink-0 whitespace-nowrap rounded-full border px-4 py-2 text-sm font-medium transition ${
                      selectedCategory === ALL_CATEGORIES
                        ? "border-sage-green bg-sage-green text-white shadow-sm"
                        : "border-soft-sage bg-white text-neutral-700 hover:border-sage-green"
                    }`}
                  >
                    All
                  </button>
                  {categoryTabs.map((category) => (
                    <button
                      key={category.id}
                      type="button"
                      role="tab"
                      aria-selected={selectedCategory === category.id}
                      onClick={() => setSelectedCategory(category.id)}
                      className={`min-h-11 shrink-0 whitespace-nowrap rounded-full border px-4 py-2 text-sm font-medium transition ${
                        selectedCategory === category.id
                          ? "border-sage-green bg-sage-green text-white shadow-sm"
                          : "border-soft-sage bg-white text-neutral-700 hover:border-sage-green"
                      }`}
                    >
                      {category.name}
                    </button>
                  ))}
                </div>

                <input
                  type="search"
                  placeholder="Search menu..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="mb-3 min-h-11 w-full rounded-lg border border-soft-sage px-3 py-2 focus:outline-none focus:ring-2 focus:ring-sage-green"
                  aria-label="Search menu"
                />

                {filteredCategories.length === 0 && (
                  <p className="text-neutral-500">
                    {search.trim() ? "No menu items match your search." : "No items in this category."}
                  </p>
                )}

                <div className="space-y-6">
                  {filteredCategories.map((category) => (
                    <div key={category.id}>
                      <div className="mb-2 flex items-center gap-1.5">
                        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-soft-sage/30 text-sage-green">
                          <CategoryGlyph name={category.name} />
                        </span>
                        <h3 className="text-xs font-semibold uppercase tracking-wide text-neutral-400">
                          {category.name}
                        </h3>
                      </div>
                      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
                        {category.items.map((item) => {
                          const lineQty = cart.find((line) => line.menuItemId === item.id)?.quantity ?? 0;
                          const available = availableQty(item.id);
                          // Stays in its category so staff know it's normally sold —
                          // only the selling action is disabled.
                          // Stock at or below zero (not enough for one sale) = LOCKED:
                          // a truly disabled button — no click, no add, no focus-select.
                          // It unlocks by itself the moment stock is recorded again.
                          const outOfStock = available !== null && available < 1;
                          const atLimit = available !== null && !outOfStock && lineQty >= available;
                          return (
                            <button
                              key={item.id}
                              type="button"
                              onClick={() => tryAdd(item)}
                              disabled={outOfStock}
                              aria-disabled={outOfStock || atLimit}
                              aria-label={outOfStock ? `${item.name} — locked, out of stock` : undefined}
                              title={outOfStock ? "Out of stock — locked until stock is added" : undefined}
                              data-locked={outOfStock ? "true" : undefined}
                              className={`group relative overflow-hidden rounded-xl border text-left shadow-sm transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage-green ${
                                outOfStock
                                  ? "pointer-events-none cursor-not-allowed select-none border-red-200 bg-neutral-100"
                                  : "border-soft-sage bg-white hover:-translate-y-0.5 hover:border-sage-green hover:shadow-md"
                              }`}
                            >
                              <span
                                className={`block aspect-[4/3] w-full overflow-hidden bg-soft-sage/15 ${
                                  outOfStock ? "opacity-40 grayscale" : ""
                                }`}
                              >
                                <MenuItemImage
                                  imageUrl={item.imageUrl}
                                  categoryName={category.name}
                                  alt={item.name}
                                  className="h-full w-full object-cover"
                                  iconClassName="h-8 w-8 text-sage-green"
                                />
                              </span>
                              {outOfStock ? (
                                <span className="absolute inset-x-2 top-1/3 flex -translate-y-1/2 items-center justify-center gap-1.5 rounded-md bg-red-600 px-2 py-1.5 text-xs font-extrabold uppercase tracking-wider text-white shadow-md">
                                  <svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.6} strokeLinecap="round" strokeLinejoin="round">
                                    <rect x="5" y="11" width="14" height="10" rx="2" />
                                    <path d="M8 11V7a4 4 0 0 1 8 0v4" />
                                  </svg>
                                  Out of stock
                                </span>
                              ) : (
                                <span
                                  aria-hidden="true"
                                  className={`absolute right-2 top-2 flex h-7 w-7 items-center justify-center rounded-full shadow-sm transition ${
                                    atLimit
                                      ? "bg-neutral-200 text-neutral-400"
                                      : "bg-white text-sage-green group-hover:bg-sage-green group-hover:text-white"
                                  }`}
                                >
                                  {lineQty > 0 ? (
                                    <span className="text-xs font-bold">{lineQty}</span>
                                  ) : (
                                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round">
                                      <path d="M12 5v14M5 12h14" />
                                    </svg>
                                  )}
                                </span>
                              )}
                              <span className="block px-2.5 py-2">
                                <span
                                  className={`block truncate text-sm font-medium ${outOfStock ? "text-neutral-500" : "text-neutral-800"}`}
                                >
                                  {item.name}
                                </span>
                                <span className="block text-xs font-semibold text-neutral-500">{formatMoney(item.price)}</span>
                                {outOfStock ? (
                                  <span className="mt-0.5 block text-[11px] font-bold uppercase text-red-700">
                                    🔒 Out of stock
                                  </span>
                                ) : (
                                  available !== null &&
                                  available <= 5 && (
                                    <span className="mt-0.5 block text-[11px] font-semibold text-amber-700">
                                      Only {available} left
                                    </span>
                                  )
                                )}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </section>

        {canOrder && !isLocked && (
        <section className="lg:sticky lg:top-4 lg:self-start">
        <div className="rounded-2xl border border-soft-sage bg-white shadow-sm">
          <div className="border-b border-soft-sage/60 px-4 py-3">
            <h2 className="text-sm font-semibold text-neutral-800">Current Order</h2>
          </div>

          <div className="p-4">
          {justSentOrder && (
            <div className="mb-3 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800">
              <p>Order #{justSentOrder.orderNumber} sent to the kitchen.</p>
              <div className="mt-1">
                <KotPrintStatus
                  order={justSentOrder}
                  canRetry={canOrder}
                  onPreview={() => setPreviewOrder(justSentOrder)}
                />
              </div>
            </div>
          )}

          {createOrder.isError &&
            (createOrder.error instanceof ApiError && createOrder.error.code === "OUT_OF_STOCK" ? (
              <div className="mb-3 rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800" role="alert">
                <p className="font-bold">Cannot send order</p>
                <p className="mt-1">{createOrder.error.message.replace(/^Cannot send order\.\s*/, "")}</p>
              </div>
            ) : (
              <p className="mb-3 rounded-lg bg-red-50 p-3 text-sm text-red-700" role="alert">
                {createOrder.error instanceof ApiError
                  ? createOrder.error.message
                  : "Couldn't send the order. Please try again."}
              </p>
            ))}

          {cart.length === 0 ? (
            <p className="text-sm text-neutral-500">No items yet. Tap a menu item to add it.</p>
          ) : (
            <div className="space-y-3">
              {cart.map((line) => {
                const noteOpen = Boolean(line.notes) || openNoteLines.has(line.menuItemId);
                const meta = menuItemLookup.get(line.menuItemId);
                return (
                  <div key={line.menuItemId} className="flex gap-3 border-b border-soft-sage/50 pb-3 last:border-0 last:pb-0">
                    <span className="h-14 w-14 shrink-0 overflow-hidden rounded-lg bg-soft-sage/20">
                      <MenuItemImage
                        imageUrl={meta?.imageUrl ?? null}
                        categoryName={meta?.categoryName ?? ""}
                        alt={line.name}
                        className="h-full w-full object-cover"
                        iconClassName="h-5 w-5 text-sage-green"
                      />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-2">
                        <span className="text-sm font-medium text-neutral-800">{line.name}</span>
                        <span className="shrink-0 text-sm font-medium text-neutral-700">
                          {formatMoney(moneyToDisplayNumber(line.price) * line.quantity)}
                        </span>
                      </div>
                      <div className="mt-1.5 flex items-center gap-2">
                        <div className="flex items-center overflow-hidden rounded-full border border-soft-sage">
                          <button
                            aria-label={`Decrease ${line.name} quantity`}
                            onClick={() => dispatch({ type: "decrement", menuItemId: line.menuItemId })}
                            className="flex h-7 w-7 items-center justify-center text-neutral-600 hover:bg-soft-sage/30"
                          >
                            −
                          </button>
                          <span className="w-6 text-center text-sm font-medium">{line.quantity}</span>
                          <button
                            aria-label={`Increase ${line.name} quantity`}
                            onClick={() => tryIncrement(line.menuItemId, line.name, line.quantity)}
                            disabled={(() => {
                              if (line.quantity >= MAX_ORDER_ITEM_QUANTITY) return true;
                              const available = availableQty(line.menuItemId);
                              return available !== null && line.quantity >= available;
                            })()}
                            className="flex h-7 w-7 items-center justify-center text-neutral-600 hover:bg-soft-sage/30 disabled:cursor-not-allowed disabled:text-neutral-300 disabled:hover:bg-transparent"
                          >
                            +
                          </button>
                        </div>
                        {!noteOpen && (
                          <button
                            onClick={() =>
                              setOpenNoteLines((prev) => new Set(prev).add(line.menuItemId))
                            }
                            className="text-xs font-medium text-neutral-400 hover:text-sage-green"
                          >
                            + Add note
                          </button>
                        )}
                        <button
                          aria-label={`Remove ${line.name}`}
                          onClick={() => dispatch({ type: "remove", menuItemId: line.menuItemId })}
                          className="ml-auto flex h-7 w-7 items-center justify-center rounded-md text-neutral-400 hover:bg-red-50 hover:text-red-600"
                        >
                          <TrashIcon />
                        </button>
                      </div>
                      {noteOpen && (
                        <input
                          type="text"
                          autoFocus={!line.notes}
                          placeholder="Note for the kitchen (e.g. no salt)"
                          value={line.notes ?? ""}
                          onChange={(e) =>
                            dispatch({ type: "setNotes", menuItemId: line.menuItemId, notes: e.target.value })
                          }
                          className="mt-2 min-h-9 w-full rounded-md border border-soft-sage bg-soft-sage/10 px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-sage-green"
                        />
                      )}
                      {(() => {
                        const available = availableQty(line.menuItemId);
                        if (available === null || line.quantity <= available) return null;
                        return (
                          <p className="mt-1.5 text-xs font-bold text-red-700" role="alert">
                            {available < 1
                              ? "OUT OF STOCK — remove it from the order"
                              : `Only ${available} left — reduce the quantity`}
                          </p>
                        );
                      })()}
                    </div>
                  </div>
                );
              })}

              <div>
                <label className="mb-1 block text-xs font-medium text-neutral-500">
                  Kitchen note (for the whole order, e.g. "make well done")
                </label>
                <input
                  type="text"
                  placeholder="Note for the kitchen"
                  value={kitchenNote}
                  onChange={(e) => setKitchenNote(e.target.value)}
                  className="min-h-9 w-full rounded-md border border-soft-sage px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-sage-green"
                />
              </div>

              <div className="flex items-center justify-between rounded-lg border border-blush bg-blush/40 px-3 py-2.5">
                <span className="text-sm font-semibold uppercase tracking-wide text-neutral-600">Total</span>
                <span className="text-lg font-semibold text-burgundy">{formatMoney(cartTotal)}</span>
              </div>

              {cartStockProblems.length > 0 && (
                <div className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800" role="alert">
                  <p className="font-bold">Cannot send order</p>
                  {cartStockProblems.map((problem) => (
                    <p key={problem} className="mt-1">
                      {problem}
                    </p>
                  ))}
                  <p className="mt-1 text-xs">Please remove it from the order or reduce the quantity.</p>
                </div>
              )}

              <Button
                variant="primary"
                className="w-full"
                onClick={handleSendOrder}
                disabled={createOrder.isPending || cartStockProblems.length > 0}
              >
                {createOrder.isPending ? "Sending..." : "Send Order"}
              </Button>
            </div>
          )}
          </div>
        </div>
        </section>
        )}
      </div>

      {previewOrder?.kitchenOrderId && (
        <KotPreview order={previewOrder} canRetry={canOrder} onBack={() => setPreviewOrder(null)} />
      )}
    </PageContainer>
  );
}
