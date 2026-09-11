import { useState } from "react";
import type { ReactNode } from "react";
import { formatMoney } from "@bit-bladi/types";
import type { PaymentDiscrepancyDto } from "@bit-bladi/types";
import { TransactionsTable } from "./TransactionsTable";

function headlineTone(d: PaymentDiscrepancyDto) {
  if (d.status === "RESOLVED") return "bg-emerald-50 text-emerald-800 border-emerald-200";
  if ((d.resolvedAccountability ?? d.accountability) === "UNASSIGNED") return "bg-amber-50 text-amber-900 border-amber-300";
  return "bg-red-50 text-red-800 border-red-200";
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <span className="text-neutral-500">{label}</span>
      <span className="text-neutral-800">{children}</span>
    </>
  );
}

/**
 * One discrepancy, with everything the accountability rules require on
 * screen at once: the headline, bill/table/waiter/cashier, expected vs
 * actual, the method, why this person carries it, and every decision made.
 * `actions` is where a manager's assign/resolve controls go — waiters and
 * cashiers see the same card read-only.
 */
export function DiscrepancyCard({ d, actions }: { d: PaymentDiscrepancyDto; actions?: ReactNode }) {
  const [showTransactions, setShowTransactions] = useState(false);

  return (
    <div className="rounded-lg border border-soft-sage bg-white shadow-sm">
      <div className={`rounded-t-lg border-b px-4 py-2 text-sm font-bold tracking-wide ${headlineTone(d)}`}>
        {d.headline}
      </div>
      <div className="p-4">
        <div className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm sm:grid-cols-[auto_1fr_auto_1fr]">
          <Field label="Bill">
            {d.billNumber !== null ? `#${d.billNumber}` : "—"}
            {d.billStatus && <span className="ml-1 text-xs text-neutral-500">({d.billStatus})</span>}
          </Field>
          <Field label="Table">{d.tableNumber ?? "—"}</Field>
          <Field label="Waiter">{d.waiterName ?? "—"}</Field>
          <Field label="Cashier">{d.cashierName ?? "—"}</Field>
          <Field label="Method">{d.channel ?? d.methodCode}</Field>
          <Field label="Shift">{d.shiftNumber !== null ? `#${d.shiftNumber}` : "—"}</Field>
          <Field label="Expected">{formatMoney(d.expectedAmount)}</Field>
          <Field label="Actual">{formatMoney(d.actualAmount)}</Field>
          <Field label="Difference">
            <span className={Number(d.difference) < 0 ? "font-semibold text-red-700" : "font-semibold text-emerald-700"}>
              {Number(d.difference) > 0 ? "+" : ""}
              {formatMoney(d.difference)}
            </span>
          </Field>
          <Field label="Raised">
            {d.createdByName} · {new Date(d.createdAt).toLocaleString()}
          </Field>
        </div>

        <div className="mt-3 rounded-md bg-neutral-50 p-2 text-sm">
          <p className="font-medium text-neutral-700">Why</p>
          <p className="text-neutral-700">{d.accountabilityExplanation}</p>
          <p className="mt-1 italic text-neutral-600">"{d.reason}"</p>
        </div>

        {d.assignedByName && (
          <p className="mt-2 text-xs text-neutral-600">
            Assigned to {d.accountability} by {d.assignedByName}
            {d.assignedAt ? ` · ${new Date(d.assignedAt).toLocaleString()}` : ""} — "{d.assignmentReason}"
          </p>
        )}
        {d.status === "RESOLVED" && (
          <p className="mt-2 text-xs text-emerald-800">
            Resolved by {d.resolvedByName}
            {d.resolvedAt ? ` · ${new Date(d.resolvedAt).toLocaleString()}` : ""} as {d.resolvedAccountability} — "
            {d.resolutionReason}"
          </p>
        )}

        {d.affectedTransactions.length > 0 && (
          <div className="mt-3">
            <button className="text-xs text-sage-green underline" onClick={() => setShowTransactions((v) => !v)}>
              {showTransactions ? "Hide" : "Show"} affected transactions ({d.affectedTransactions.length})
            </button>
            {showTransactions && (
              <div className="mt-2">
                <TransactionsTable rows={d.affectedTransactions} />
              </div>
            )}
          </div>
        )}

        {actions && <div className="mt-3 border-t border-soft-sage/60 pt-3">{actions}</div>}
      </div>
    </div>
  );
}
