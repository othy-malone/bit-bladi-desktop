import { useState } from "react";
import type { ReactNode } from "react";
import { formatMoney } from "@bit-bladi/types";
import type { MethodReconciliationRow, ReconciliationTransactionRow } from "@bit-bladi/types";
import { TransactionsTable } from "./TransactionsTable";

/**
 * EXPECTED / ACTUAL / DIFFERENCE for every rail — Cash, the three M-Pesa
 * channels, Card. The expected figure is what the POS recorded and is never
 * adjusted to match; when a rail doesn't balance, every payment behind it is
 * listed so the gap can be traced line by line.
 */
export function ReconciliationTable({
  rows,
  renderActual,
  canConfirm,
  onConfirm,
  confirmingId,
}: {
  rows: MethodReconciliationRow[];
  /** Replaces the plain actual figure — e.g. an input while the cashier is counting. */
  renderActual?: (row: MethodReconciliationRow) => ReactNode;
  canConfirm?: (row: ReconciliationTransactionRow) => boolean;
  onConfirm?: (paymentId: string) => void;
  confirmingId?: string | null;
}) {
  const [open, setOpen] = useState<Record<string, boolean>>({});

  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[520px] text-sm">
        <thead>
          <tr className="text-left text-xs uppercase tracking-wide text-neutral-500">
            <th className="py-1 pr-2">Payment method</th>
            <th className="py-1 pr-2 text-right">Expected</th>
            <th className="py-1 pr-2 text-right">Actual</th>
            <th className="py-1 text-right">Difference</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const mismatch = row.difference !== null && !row.isBalanced;
            const uncounted = row.actual === null && Math.abs(Number(row.expected)) >= 0.005;
            // A mismatched rail opens its transaction list by default; any other can be opened on demand.
            const expanded = open[row.key] ?? mismatch;
            return (
              <FragmentRow key={row.key}>
                <tr className="border-t border-soft-sage/60 align-middle">
                  <td className="py-1.5 pr-2">
                    <span className="font-medium text-neutral-800">{row.label}</span>
                    {row.transactions.length > 0 && (
                      <button
                        className="ml-2 text-xs text-sage-green underline"
                        onClick={() => setOpen((prev) => ({ ...prev, [row.key]: !expanded }))}
                      >
                        {expanded ? "hide" : `${row.transactions.length} payment(s)`}
                      </button>
                    )}
                    {Number(row.refunds) > 0 && (
                      <span className="block text-[11px] text-burgundy">
                        incl. −{formatMoney(row.refunds)} refunded
                      </span>
                    )}
                  </td>
                  <td className="py-1.5 pr-2 text-right">{formatMoney(row.expected)}</td>
                  <td className="py-1.5 pr-2 text-right">
                    {renderActual ? renderActual(row) : row.actual !== null ? formatMoney(row.actual) : "—"}
                  </td>
                  <td
                    className={`py-1.5 text-right font-semibold ${
                      mismatch ? "text-red-700" : row.isBalanced && !uncounted ? "text-emerald-700" : "text-neutral-400"
                    }`}
                  >
                    {row.difference !== null
                      ? `${Number(row.difference) > 0 ? "+" : ""}${formatMoney(row.difference)}`
                      : uncounted
                        ? "not entered"
                        : "—"}
                  </td>
                </tr>
                {expanded && row.transactions.length > 0 && (
                  <tr>
                    <td colSpan={4} className="bg-neutral-50 px-2 pb-2">
                      {mismatch && (
                        <p className="pt-2 text-xs font-semibold text-red-700">
                          {row.label} does not balance — every payment behind the expected figure:
                        </p>
                      )}
                      <TransactionsTable
                        rows={row.transactions}
                        canConfirm={canConfirm}
                        onConfirm={onConfirm}
                        confirmingId={confirmingId}
                      />
                    </td>
                  </tr>
                )}
              </FragmentRow>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function FragmentRow({ children }: { children: ReactNode }) {
  return <>{children}</>;
}
