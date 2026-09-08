import { useMemo, useReducer, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { formatMoney, hasPermission, moneyToDisplayNumber } from "@bit-bladi/types";
import type { OrderDto } from "@bit-bladi/types";
import { Button, StatusBadge } from "@bit-bladi/ui";
import { PageContainer } from "../components/PageContainer";
import { CategoryGlyph } from "../components/CategoryGlyph";
import { MenuItemImage } from "../components/MenuItemImage";
import { usePageHeader } from "../lib/PageHeaderContext";
import { useAuth } from "../lib/AuthContext";
import { useCreateOrderMutation, useMenuQuery, useRetryKotPrintMutation, useTableQuery } from "../lib/queries";
import { useRequestCancellationMutation } from "../lib/managerQueries";
import { cartReducer } from "../lib/cartReducer";
import { ApiError } from "../lib/apiClient";
import { fetchBillPdf } from "../lib/receiptPdf";
import { usePdfPreview } from "../lib/usePdfPreview";
import { PdfPreviewOverlay } from "../components/PdfPreviewOverlay";
import { toKotView } from "../components/KitchenOrderTicket";
import { KotPreviewOverlay } from "../components/KotPreviewOverlay";

const NON_CANCELLABLE_STATUSES = new Set(["CANCEL_REQUESTED", "CANCELLED", "VOIDED", "PAID"]);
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

  const previewLink = (
    <button className="text-xs text-neutral-500 underline hover:text-sage-green" onClick={onPreview}>
      Preview KOT
    </button>
  );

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

/** Cancellation is manager-side only — a manager cancels the order directly, no separate approval step. */
function CancelControl({ orderId, tableId }: { orderId: string; tableId: string }) {
  const cancelOrder = useRequestCancellationMutation();
  const queryClient = useQueryClient();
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
                  queryClient.invalidateQueries({ queryKey: ["tables", tableId] });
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
 * Root cause of "button disappears immediately, no bill, no error": the
 * server marks the bill printed (`billPrintedAt`) as its very first action,
 * *before* it finishes generating/streaming the actual PDF (see
 * tableService.printBill) -- so anything that independently refetches this
 * table (React Query's default `refetchOnWindowFocus`, for one) could see
 * the new flag and flip the caller's ternary over to the "printed" summary
 * component while this component's own `fetchBillPdf` call was still in
 * flight (or had already failed) -- unmounting the very component tracking
 * that attempt's `state`/`error`, destroying the feedback before it could
 * ever render. From the cashier's side: click -> button vanishes -> nothing
 * -> no error, exactly this bug.
 *
 * Fix: `billPrintedAt` only decides what to show when there's no local
 * attempt in flight or freshly failed -- `state` always wins over it while
 * printing or in error, so a race with the server-driven flag can no
 * longer yank this out from under an attempt that hasn't resolved yet.
 *
 * Reprinting (§ product decision 2026-09-08) is a deliberately separate
 * branch below, not folded into the same generic printing/error UI as the
 * first print — it needs its own permission gate (`canReprint`) and always
 * needs a reason collected *before* the request is even made, which the
 * plain "click to print" flow above never did and still doesn't need to.
 */
function PrintBillControl({
  tableId,
  billPrintedAt,
  billPrintedByName,
  canSettle,
  canReprint,
  onSettle,
}: {
  tableId: string;
  billPrintedAt: string | null;
  billPrintedByName: string | null;
  canSettle: boolean;
  canReprint: boolean;
  onSettle: () => void;
}) {
  const { accessToken } = useAuth();
  const queryClient = useQueryClient();
  const [state, setState] = useState<"idle" | "printing" | "error">("idle");
  const [error, setError] = useState<string | null>(null);
  const [showReprintPanel, setShowReprintPanel] = useState(false);
  const pdfPreview = usePdfPreview();

  async function handlePrint(reprint: boolean, reason?: string) {
    if (!accessToken) {
      setState("error");
      setError("Your session isn't ready yet. Please wait a moment and try again.");
      return;
    }
    setState("printing");
    setError(null);
    try {
      const url = await fetchBillPdf(tableId, accessToken, reprint, reason);
      await queryClient.invalidateQueries({ queryKey: ["tables", tableId] });
      setState("idle");
      setShowReprintPanel(false);
      pdfPreview.open(url, reprint ? "Bill Preview (reprint)" : "Bill Preview");
    } catch (err) {
      setState("error");
      setError(err instanceof ApiError ? err.message : "Couldn't print the bill. Please try again.");
    }
  }

  const preview = pdfPreview.preview && (
    <PdfPreviewOverlay url={pdfPreview.preview.url} title={pdfPreview.preview.title} onBack={pdfPreview.close} />
  );

  // The bill isn't printed yet — the plain, unrestricted first-print flow.
  if (!billPrintedAt) {
    return (
      <div>
        <Button
          variant="secondary"
          className="w-full"
          onClick={() => handlePrint(false)}
          disabled={state === "printing"}
        >
          {state === "printing" ? "Printing..." : "Print Bill"}
        </Button>
        {state === "error" && (
          <p className="mt-2 text-sm text-red-700" role="alert">
            {error}
          </p>
        )}
        {preview}
      </div>
    );
  }

  // Bill already printed — locked summary, settle link, and (manager/owner
  // only) a reprint action that always demands a reason first.
  return (
    <div>
      <div className="flex items-center justify-between">
        <p className="text-xs text-neutral-500">
          Bill printed by {billPrintedByName}
          {!canSettle && " — take it to the cashier to pay."}
        </p>
        <div className="flex items-center gap-3">
          {canReprint && !showReprintPanel && (
            <button
              className="text-xs text-neutral-500 underline"
              onClick={() => {
                setState("idle");
                setError(null);
                setShowReprintPanel(true);
              }}
            >
              Reprint Bill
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
          isPending={state === "printing"}
          error={state === "error" ? error : null}
          onCancel={() => {
            setShowReprintPanel(false);
            setState("idle");
            setError(null);
          }}
          onConfirm={(reason) => handlePrint(true, reason)}
        />
      )}
      {preview}
    </div>
  );
}

export function TableOrderPage() {
  const { id } = useParams<{ id: string }>();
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
  const table = useTableQuery(id!);
  const menu = useMenuQuery();
  const createOrder = useCreateOrderMutation();

  const [cart, dispatch] = useReducer(cartReducer, []);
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

  async function handleSendOrder() {
    setJustSentOrder(null);
    try {
      const result = await createOrder.mutateAsync({
        tableId: id!,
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
    } catch {
      // error surfaced below via createOrder.error
    }
  }

  usePageHeader(
    table.data ? (
      <>
        <span className="text-neutral-400">/</span>
        <span className="font-medium text-neutral-700">Table {table.data.number}</span>
        <StatusBadge status={table.data.status} />
      </>
    ) : null
  );

  if (table.isLoading || menu.isLoading) {
    return <p className="p-6 text-neutral-500">Loading table...</p>;
  }

  if (table.isError || !table.data) {
    return (
      <p className="p-6 text-red-700" role="alert">
        Couldn't load this table.{" "}
        <button className="underline" onClick={() => navigate("/")}>
          Back to tables
        </button>
      </p>
    );
  }

  const existingOrders = table.data.activeSession?.orders ?? [];
  // The bill lock (§ product decision 2026-09-08): once the bill is
  // printed, the order is locked — no more items, regardless of role. This
  // is purely UX; the actual enforcement is server-side (orderService
  // rejects with 409 either way), but hiding the add-item UI here means
  // nobody has to hit that error to find out. Comes straight from the
  // table/session the backend already returns — never local/browser state,
  // so it survives a refresh, a logout/login, or a different device
  // entirely without any extra work.
  const isLocked = Boolean(table.data.activeSession?.billPrintedAt);

  return (
    <PageContainer wide>
      <button className="mb-4 text-sm font-medium text-sage-green underline" onClick={() => navigate("/tables")}>
        ← Back to tables
      </button>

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
                        <CancelControl orderId={order.id} tableId={id!} />
                      )}
                    </div>
                    <div className="text-right font-medium text-neutral-600">{formatMoney(order.total)}</div>
                  </div>
                </div>
              ))}

              <PrintBillControl
                tableId={id!}
                billPrintedAt={table.data.activeSession?.billPrintedAt ?? null}
                billPrintedByName={table.data.activeSession?.billPrintedByName ?? null}
                canSettle={canSettle}
                canReprint={hasPermission(user?.role, "BILL_REPRINT")}
                onSettle={() => navigate(`/bills/${id}`)}
              />
            </div>
          )}

          {canOrder && isLocked && (
            <div className="rounded-lg border border-blush bg-blush/40 p-4 text-sm">
              <p className="font-semibold text-burgundy">Bill printed — Order locked</p>
              <p className="mt-1 text-neutral-600">
                The bill has already been printed for this table. Items can no longer be added or changed
                through the normal order screen.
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
                          return (
                            <button
                              key={item.id}
                              onClick={() => dispatch({ type: "add", item })}
                              className="group relative overflow-hidden rounded-xl border border-soft-sage bg-white text-left shadow-sm transition hover:-translate-y-0.5 hover:border-sage-green hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage-green"
                            >
                              <span className="block aspect-[4/3] w-full overflow-hidden bg-soft-sage/15">
                                <MenuItemImage
                                  imageUrl={item.imageUrl}
                                  categoryName={category.name}
                                  alt={item.name}
                                  className="h-full w-full object-cover"
                                  iconClassName="h-8 w-8 text-sage-green"
                                />
                              </span>
                              <span
                                aria-hidden="true"
                                className="absolute right-2 top-2 flex h-7 w-7 items-center justify-center rounded-full bg-white text-sage-green shadow-sm transition group-hover:bg-sage-green group-hover:text-white"
                              >
                                {lineQty > 0 ? (
                                  <span className="text-xs font-bold">{lineQty}</span>
                                ) : (
                                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round">
                                    <path d="M12 5v14M5 12h14" />
                                  </svg>
                                )}
                              </span>
                              <span className="block px-2.5 py-2">
                                <span className="block truncate text-sm font-medium text-neutral-800">{item.name}</span>
                                <span className="block text-xs font-semibold text-neutral-500">{formatMoney(item.price)}</span>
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

          {createOrder.isError && (
            <p className="mb-3 rounded-lg bg-red-50 p-3 text-sm text-red-700" role="alert">
              {createOrder.error instanceof ApiError
                ? createOrder.error.message
                : "Couldn't send the order. Please try again."}
            </p>
          )}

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
                            onClick={() => dispatch({ type: "increment", menuItemId: line.menuItemId })}
                            className="flex h-7 w-7 items-center justify-center text-neutral-600 hover:bg-soft-sage/30"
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

              <Button
                variant="primary"
                className="w-full"
                onClick={handleSendOrder}
                disabled={createOrder.isPending}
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

      {previewOrder && table.data && (
        <KotPreviewOverlay
          order={toKotView(previewOrder, table.data)}
          onBack={() => setPreviewOrder(null)}
        />
      )}
    </PageContainer>
  );
}
