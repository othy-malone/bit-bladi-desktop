import { useMemo, useReducer, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { formatMoney, moneyToDisplayNumber } from "@bit-bladi/types";
import type { OrderDto } from "@bit-bladi/types";
import { Button, StatusBadge } from "@bit-bladi/ui";
import { StaffHeader } from "../components/StaffHeader";
import { useAuth } from "../lib/AuthContext";
import { useCreateOrderMutation, useMenuQuery, useRetryKotPrintMutation, useTableQuery } from "../lib/queries";
import { useRequestCancellationMutation } from "../lib/managerQueries";
import { cartReducer } from "../lib/cartReducer";
import { ApiError } from "../lib/apiClient";
import { fetchBillPdf } from "../lib/receiptPdf";
import { usePdfPreview } from "../lib/usePdfPreview";
import { PdfPreviewOverlay } from "../components/PdfPreviewOverlay";

const NON_CANCELLABLE_STATUSES = new Set(["CANCEL_REQUESTED", "CANCELLED", "VOIDED", "PAID"]);
const ALL_CATEGORIES = "all";

/**
 * Surfaces the KOT print outcome per order (§ automatic KOT printing) —
 * "printed successfully" when it went through, or "KOT PRINT FAILED" with a
 * Retry action when it didn't. Retrying re-sends the *existing* KOT (see
 * kitchenService.retryPrint) — it never creates another order or KOT.
 */
function KotPrintStatus({ order, canRetry }: { order: OrderDto; canRetry: boolean }) {
  const retryPrint = useRetryKotPrintMutation();

  if (order.kotPrintedAt) {
    return <p className="text-xs text-emerald-700">KOT #{order.orderNumber} printed successfully.</p>;
  }

  if (order.kotPrintFailedAt && order.kitchenOrderId) {
    return (
      <div className="flex items-center gap-2">
        <p className="text-xs font-medium text-red-600">KOT PRINT FAILED</p>
        {canRetry && (
          <button
            className="text-xs text-sage-green underline disabled:text-neutral-300"
            disabled={retryPrint.isPending}
            onClick={() => retryPrint.mutate(order.kitchenOrderId!)}
          >
            {retryPrint.isPending ? "Retrying..." : "RETRY KOT"}
          </button>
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

function PrintBillControl({ tableId }: { tableId: string }) {
  const { accessToken } = useAuth();
  const queryClient = useQueryClient();
  const [state, setState] = useState<"idle" | "printing" | "error">("idle");
  const [error, setError] = useState<string | null>(null);
  const pdfPreview = usePdfPreview();

  async function handlePrint() {
    if (!accessToken) return;
    setState("printing");
    setError(null);
    try {
      const url = await fetchBillPdf(tableId, accessToken);
      await queryClient.invalidateQueries({ queryKey: ["tables", tableId] });
      setState("idle");
      pdfPreview.open(url, "Bill Preview");
    } catch (err) {
      setState("error");
      setError(err instanceof ApiError ? err.message : "Couldn't print the bill.");
    }
  }

  return (
    <div>
      <Button variant="secondary" className="w-full" onClick={handlePrint} disabled={state === "printing"}>
        {state === "printing" ? "Printing..." : "Print Bill"}
      </Button>
      {state === "error" && (
        <p className="mt-2 text-sm text-red-700" role="alert">
          {error}
        </p>
      )}
      {pdfPreview.preview && (
        <PdfPreviewOverlay url={pdfPreview.preview.url} title={pdfPreview.preview.title} onBack={pdfPreview.close} />
      )}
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
  const table = useTableQuery(id!);
  const menu = useMenuQuery();
  const createOrder = useCreateOrderMutation();

  const [cart, dispatch] = useReducer(cartReducer, []);
  const [search, setSearch] = useState("");
  const [selectedCategory, setSelectedCategory] = useState<string>(ALL_CATEGORIES);
  const [justSentOrder, setJustSentOrder] = useState<OrderDto | null>(null);

  // Tabs come straight from the backend's category records (CategoryDto[])
  // — never hardcoded — so adding/renaming a category in Menu Management
  // shows up here with no frontend change.
  const categoryTabs = useMemo(() => (menu.data ?? []).map((c) => ({ id: c.id, name: c.name })), [menu.data]);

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
      });
      dispatch({ type: "clear" });
      setJustSentOrder(result.order);
    } catch {
      // error surfaced below via createOrder.error
    }
  }

  if (table.isLoading || menu.isLoading) {
    return (
      <div className="min-h-screen bg-warm-white">
        <StaffHeader backTo="/tables" />
        <p className="p-6 text-neutral-500">Loading table...</p>
      </div>
    );
  }

  if (table.isError || !table.data) {
    return (
      <div className="min-h-screen bg-warm-white">
        <StaffHeader backTo="/tables" />
        <p className="p-6 text-red-700" role="alert">
          Couldn't load this table.{" "}
          <button className="underline" onClick={() => navigate("/")}>
            Back to tables
          </button>
        </p>
      </div>
    );
  }

  const existingOrders = table.data.activeSession?.orders ?? [];

  return (
    <div className="min-h-screen bg-warm-white">
      <StaffHeader backTo="/tables">
        <span className="text-neutral-400">/</span>
        <span className="font-medium text-neutral-700">Table {table.data.number}</span>
        <StatusBadge status={table.data.status} />
      </StaffHeader>

      <main className="mx-auto grid max-w-5xl grid-cols-1 gap-6 px-4 py-6 md:grid-cols-2">
        <section>
          <button className="mb-3 text-sm text-sage-green underline" onClick={() => navigate("/")}>
            ← Back to tables
          </button>

          {existingOrders.length > 0 && (
            <div className="mb-6 space-y-2">
              <h2 className="text-sm font-semibold uppercase tracking-wide text-neutral-500">
                Already sent
              </h2>
              {existingOrders.map((order) => (
                <div key={order.id} className="rounded-lg border border-soft-sage bg-white p-3 text-sm">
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
                    <KotPrintStatus order={order} canRetry={canOrder} />
                  </div>
                  <div className="mt-1 flex items-center justify-between">
                    <div>
                      {canCancel && !NON_CANCELLABLE_STATUSES.has(order.status) && (
                        <CancelControl orderId={order.id} tableId={id!} />
                      )}
                    </div>
                    <div className="text-right font-medium text-muted-gold">{formatMoney(order.total)}</div>
                  </div>
                </div>
              ))}

              {table.data.activeSession?.billPrintedAt ? (
                <div className="flex items-center justify-between">
                  <p className="text-xs text-neutral-500">
                    Bill printed by {table.data.activeSession.billPrintedByName}
                  </p>
                  {/* ROLE_PERMISSIONS.SETTLE_PAYMENT now includes WAITER — the
                      customer can pay whoever's at the table, not only a
                      cashier, once the bill's been printed for them. */}
                  <button
                    className="text-sm font-medium text-sage-green underline"
                    onClick={() => navigate(`/bills/${id}`)}
                  >
                    Settle Bill →
                  </button>
                </div>
              ) : (
                <PrintBillControl tableId={id!} />
              )}
            </div>
          )}

          {canOrder && (
            <>
              <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-neutral-500">Menu</h2>

              <div
                className="mb-3 flex gap-2 overflow-x-auto pb-1"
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

              <div className="space-y-4">
                {filteredCategories.map((category) => (
                  <div key={category.id}>
                    <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-neutral-400">
                      {category.name}
                    </h3>
                    <div className="grid grid-cols-2 gap-2">
                      {category.items.map((item) => (
                        <button
                          key={item.id}
                          onClick={() => dispatch({ type: "add", item })}
                          className="flex min-h-11 flex-col items-start rounded-lg border border-soft-sage bg-white px-3 py-2 text-left hover:border-sage-green focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage-green"
                        >
                          <span className="text-sm font-medium">{item.name}</span>
                          <span className="text-xs text-muted-gold">{formatMoney(item.price)}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </section>

        {canOrder && (
        <section>
          <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-neutral-500">
            Current order
          </h2>

          {justSentOrder && (
            <div className="mb-3 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800">
              <p>Order #{justSentOrder.orderNumber} sent to the kitchen.</p>
              <div className="mt-1">
                <KotPrintStatus order={justSentOrder} canRetry={canOrder} />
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
            <p className="text-neutral-500">No items yet. Tap a menu item to add it.</p>
          ) : (
            <div className="space-y-2">
              {cart.map((line) => (
                <div key={line.menuItemId} className="rounded-lg border border-soft-sage bg-white p-3">
                  <div className="flex items-center justify-between">
                    <span className="font-medium">{line.name}</span>
                    <span className="text-muted-gold">
                      {formatMoney(moneyToDisplayNumber(line.price) * line.quantity)}
                    </span>
                  </div>
                  <div className="mt-2 flex items-center gap-2">
                    <button
                      aria-label={`Decrease ${line.name} quantity`}
                      onClick={() => dispatch({ type: "decrement", menuItemId: line.menuItemId })}
                      className="flex h-8 w-8 items-center justify-center rounded-full border border-soft-sage"
                    >
                      −
                    </button>
                    <span className="w-6 text-center">{line.quantity}</span>
                    <button
                      aria-label={`Increase ${line.name} quantity`}
                      onClick={() => dispatch({ type: "increment", menuItemId: line.menuItemId })}
                      className="flex h-8 w-8 items-center justify-center rounded-full border border-soft-sage"
                    >
                      +
                    </button>
                    <button
                      onClick={() => dispatch({ type: "remove", menuItemId: line.menuItemId })}
                      className="ml-auto text-sm text-red-600"
                    >
                      Remove
                    </button>
                  </div>
                  <input
                    type="text"
                    placeholder="Note (e.g. no salt)"
                    value={line.notes ?? ""}
                    onChange={(e) =>
                      dispatch({ type: "setNotes", menuItemId: line.menuItemId, notes: e.target.value })
                    }
                    className="mt-2 min-h-9 w-full rounded-md border border-soft-sage px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-sage-green"
                  />
                </div>
              ))}

              <div className="flex items-center justify-between border-t border-soft-sage pt-2 text-lg font-semibold">
                <span>Total</span>
                <span className="text-muted-gold">{formatMoney(cartTotal)}</span>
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
        </section>
        )}
      </main>
    </div>
  );
}
