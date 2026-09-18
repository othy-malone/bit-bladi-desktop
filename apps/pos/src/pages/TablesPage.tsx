import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { StatusBadge } from "@bit-bladi/ui";
import { PageContainer } from "../components/PageContainer";
import { usePageHeader } from "../lib/PageHeaderContext";
import { useFindOrderByNumberMutation, useTablesQuery } from "../lib/queries";
import { useAuth } from "../lib/AuthContext";
import { ApiError } from "../lib/apiClient";

/**
 * Lets a cashier jump straight to a bill from the order number a waiter
 * gave them, instead of having to know which table it was (§ payment
 * workflow: "waiter gives the bill/order number to the cashier, cashier
 * searches the order").
 */
function FindOrderByNumber() {
  const navigate = useNavigate();
  const findOrder = useFindOrderByNumberMutation();
  const [orderNumber, setOrderNumber] = useState("");

  function handleSearch() {
    const parsed = Number(orderNumber);
    if (!orderNumber.trim() || !Number.isInteger(parsed) || parsed <= 0) return;
    findOrder.mutate(parsed, {
      // A dine-in table has one open session, so its id still identifies the
      // bill. The ONLINE pseudo-table carries many at once, so the cashier is
      // taken to that exact order's session instead — which is why the lookup
      // now returns the session id as well.
      onSuccess: (data) =>
        navigate(
          data.kind === "DINE_IN" ? `/bills/${data.tableId}` : `/bills/session/${data.tableSessionId}`
        ),
    });
  }

  return (
    <div className="mb-6 rounded-lg border border-soft-sage bg-white shadow-sm p-4">
      <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-neutral-500">Find by order #</h2>
      <div className="flex gap-2">
        <input
          type="number"
          inputMode="numeric"
          placeholder="e.g. 1032"
          value={orderNumber}
          onChange={(e) => setOrderNumber(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && handleSearch()}
          className="min-h-11 flex-1 rounded-lg border border-soft-sage px-3 py-2 focus:outline-none focus:ring-2 focus:ring-sage-green"
        />
        <button
          className="min-h-11 rounded-lg bg-sage-green px-4 text-sm font-medium text-white disabled:opacity-50"
          disabled={findOrder.isPending || !orderNumber.trim()}
          onClick={handleSearch}
        >
          {findOrder.isPending ? "Searching..." : "Find"}
        </button>
      </div>
      {findOrder.isError && (
        <p className="mt-2 text-sm text-red-700" role="alert">
          {findOrder.error instanceof ApiError ? findOrder.error.message : "Couldn't find that order."}
        </p>
      )}
    </div>
  );
}

/**
 * Online sits beside the tables as one tile (§ floor grid). It is an
 * order-type launcher, not a place anyone sits: tapping it opens the list of
 * open online orders rather than a single session, which is why it never
 * shows a table status and never reads as occupied.
 *
 * There is deliberately no Take Away tile — a takeaway is sold as ordinary
 * "Take Away ..." menu items on a normal table order.
 *
 * Styled from the same tile as a table so the grid still reads as one set of
 * buttons, with a dashed border as the only signal that this one is a
 * different kind of thing.
 */
function OnlineTile({ isCashierView }: { isCashierView: boolean }) {
  const navigate = useNavigate();
  return (
    <button
      onClick={() => navigate("/online")}
      className="flex min-h-24 flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-sage-green bg-white shadow-sm p-4 text-center transition hover:border-sage-green focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage-green"
    >
      <span className="text-lg font-semibold uppercase text-neutral-800">Online</span>
      <span className="text-xs text-neutral-500">{isCashierView ? "Open orders" : "Orders"}</span>
    </button>
  );
}

export function TablesPage() {
  const { data: tables, isLoading, isError, error } = useTablesQuery();
  const navigate = useNavigate();
  const { user } = useAuth();
  const isCashierView = user?.role === "CASHIER";
  const canSearchOrder = user?.role === "CASHIER" || user?.role === "MANAGER" || user?.role === "OWNER";

  usePageHeader(
    <h1 className="text-base font-semibold text-neutral-800">
      {isCashierView ? "Tables — select one to settle its bill" : "Tables"}
    </h1>
  );

  return (
    <PageContainer>
      <div className="mx-auto max-w-3xl">
        {canSearchOrder && <FindOrderByNumber />}

        {isLoading && <p className="text-neutral-500">Loading tables...</p>}

        {isError && (
          <p className="rounded-lg bg-red-50 p-4 text-red-700" role="alert">
            Couldn't load tables: {error instanceof Error ? error.message : "Unknown error"}
          </p>
        )}

        {tables && tables.length === 0 && (
          <p className="mb-4 text-neutral-500">No tables are configured yet. Ask a manager to add some.</p>
        )}

        {tables && (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
            <OnlineTile isCashierView={isCashierView} />
            {tables.map((table) => {
              const disabled = isCashierView && table.status !== "OCCUPIED";
              return (
                <button
                  key={table.id}
                  disabled={disabled}
                  onClick={() => navigate(isCashierView ? `/bills/${table.id}` : `/tables/${table.id}`)}
                  className="flex min-h-24 flex-col items-center justify-center gap-2 rounded-xl border border-soft-sage bg-white shadow-sm p-4 text-center transition hover:border-sage-green focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage-green disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:border-soft-sage"
                >
                  <span className="text-lg font-semibold text-neutral-800">{table.number}</span>
                  <StatusBadge status={table.status} />
                </button>
              );
            })}
          </div>
        )}
      </div>
    </PageContainer>
  );
}
