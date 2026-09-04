import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { StatusBadge } from "@bit-bladi/ui";
import { StaffHeader } from "../components/StaffHeader";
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
      onSuccess: (data) => navigate(`/bills/${data.tableId}`),
    });
  }

  return (
    <div className="mb-6 rounded-lg border border-soft-sage bg-white p-4">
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

export function TablesPage() {
  const { data: tables, isLoading, isError, error } = useTablesQuery();
  const navigate = useNavigate();
  const { user } = useAuth();
  const isCashierView = user?.role === "CASHIER";
  const canSearchOrder = user?.role === "CASHIER" || user?.role === "MANAGER" || user?.role === "OWNER";
  // For WAITER/CASHIER this is their own role home (RoleHome) — nothing to
  // go back to. For MANAGER/OWNER it's a screen reached via ManagerLayout's
  // "Tables" tab, but this route renders outside ManagerLayout (no tab bar
  // here), so without this they'd have no way back to the dashboard at all.
  const isManagerView = user?.role === "MANAGER" || user?.role === "OWNER";

  return (
    <div className="min-h-screen bg-warm-white">
      <StaffHeader backTo={isManagerView ? "/manager" : undefined} />
      <main className="mx-auto max-w-3xl px-4 py-6">
        <div className="mb-4 flex items-center justify-between">
          <h1 className="text-lg font-semibold text-neutral-800">
            {isCashierView ? "Tables — select one to settle its bill" : "Tables"}
          </h1>
          {isCashierView && (
            <div className="flex gap-3">
              <button className="text-sm text-sage-green underline" onClick={() => navigate("/sales-today")}>
                Sales Today
              </button>
              <button className="text-sm text-sage-green underline" onClick={() => navigate("/shift")}>
                My Shift
              </button>
            </div>
          )}
        </div>

        {canSearchOrder && <FindOrderByNumber />}

        {isLoading && <p className="text-neutral-500">Loading tables...</p>}

        {isError && (
          <p className="rounded-lg bg-red-50 p-4 text-red-700" role="alert">
            Couldn't load tables: {error instanceof Error ? error.message : "Unknown error"}
          </p>
        )}

        {tables && tables.length === 0 && (
          <p className="text-neutral-500">No tables are configured yet. Ask a manager to add some.</p>
        )}

        {tables && tables.length > 0 && (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
            {tables.map((table) => {
              const disabled = isCashierView && table.status !== "OCCUPIED";
              return (
                <button
                  key={table.id}
                  disabled={disabled}
                  onClick={() => navigate(isCashierView ? `/bills/${table.id}` : `/tables/${table.id}`)}
                  className="flex min-h-24 flex-col items-center justify-center gap-2 rounded-xl border border-soft-sage bg-white p-4 text-center transition hover:border-sage-green focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage-green disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:border-soft-sage"
                >
                  <span className="text-lg font-semibold text-neutral-800">{table.number}</span>
                  <StatusBadge status={table.status} />
                </button>
              );
            })}
          </div>
        )}
      </main>
    </div>
  );
}
