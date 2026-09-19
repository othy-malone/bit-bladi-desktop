import { useNavigate } from "react-router-dom";
import { formatMoney } from "@bit-bladi/types";
import type { OnlineOrderSummaryDto } from "@bit-bladi/types";
import { PageContainer } from "../components/PageContainer";
import { usePageHeader } from "../lib/PageHeaderContext";
import { useAuth } from "../lib/AuthContext";
import { useOnlineOrdersQuery } from "../lib/queries";

/**
 * The open online orders behind the ONLINE tile (§ floor grid).
 *
 * Deliberately a list rather than a grid of pseudo-tables: every online
 * order is its own session and its own bill, and nothing here merges two of
 * them. A waiter starts a new one; a cashier settles an existing one, which
 * is why the "New" button is hidden in the cashier view — exactly as the
 * tables grid disables tables with nothing to settle.
 */
function OnlineOrderRow({
  order,
  isCashierView,
  onOpen,
}: {
  order: OnlineOrderSummaryDto;
  isCashierView: boolean;
  onOpen: () => void;
}) {
  const orderLabel = order.orderNumbers.length > 0 ? `Order #${order.orderNumbers.join(", #")}` : "No orders yet";
  const who = [order.customerName, order.customerPhone].filter(Boolean).join(" · ");
  return (
    <button
      onClick={onOpen}
      className="flex min-h-16 w-full items-center justify-between gap-3 rounded-xl border border-soft-sage bg-white p-4 text-left shadow-sm transition hover:border-sage-green focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage-green"
    >
      <span className="min-w-0">
        <span className="block font-semibold text-neutral-800">{orderLabel}</span>
        <span className="block truncate text-sm text-neutral-500">
          {who || (isCashierView ? "No customer details" : "No customer name")}
        </span>
        {order.deliveryAddress && (
          <span className="block truncate text-xs text-neutral-400">{order.deliveryAddress}</span>
        )}
        {order.paymentMethods.length > 0 && (
          <span className="block truncate text-xs font-medium text-sage-green">
            Paid by {order.paymentMethods.join(" + ")}
          </span>
        )}
      </span>
      <span className="shrink-0 text-right">
        <span className="block font-semibold text-neutral-800">{formatMoney(order.total)}</span>
        <span className="block text-xs text-neutral-500">
          {order.billPrintedAt ? `Bill ${order.billNumber ? `B${order.billNumber}` : "printed"}` : "Not billed"}
        </span>
      </span>
    </button>
  );
}

export function OnlineOrdersPage() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const isCashierView = user?.role === "CASHIER";
  const { data: orders, isLoading, isError, error } = useOnlineOrdersQuery();

  usePageHeader(
    <h1 className="text-base font-semibold text-neutral-800">
      Online{isCashierView ? " — select an order to settle" : ""}
    </h1>
  );

  return (
    <PageContainer>
      <div className="mx-auto max-w-3xl">
        <button
          className="mb-4 text-sm text-neutral-500 underline hover:text-sage-green"
          onClick={() => navigate("/tables")}
        >
          ← Back to tables
        </button>

        {!isCashierView && (
          <button
            className="mb-4 min-h-12 w-full rounded-xl bg-sage-green px-4 text-sm font-semibold uppercase tracking-wide text-white"
            onClick={() => navigate("/online/new")}
          >
            New Online Order
          </button>
        )}

        {isLoading && <p className="text-neutral-500">Loading online orders...</p>}

        {isError && (
          <p className="rounded-lg bg-red-50 p-4 text-red-700" role="alert">
            Couldn't load online orders: {error instanceof Error ? error.message : "Unknown error"}
          </p>
        )}

        {orders && orders.length === 0 && (
          <p className="text-neutral-500">No open online orders right now.</p>
        )}

        {orders && orders.length > 0 && (
          <div className="flex flex-col gap-3">
            {orders.map((order) => (
              <OnlineOrderRow
                key={order.sessionId}
                order={order}
                isCashierView={isCashierView}
                onOpen={() =>
                  navigate(
                    isCashierView ? `/bills/session/${order.sessionId}` : `/online/${order.sessionId}`
                  )
                }
              />
            ))}
          </div>
        )}
      </div>
    </PageContainer>
  );
}
