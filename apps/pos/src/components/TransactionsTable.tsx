import { formatMoney } from "@bit-bladi/types";
import type { ReconciliationTransactionRow } from "@bit-bladi/types";

/**
 * The payments behind a reconciliation figure, line by line — bill, table,
 * waiter, who recorded it, who confirmed it. Shown wherever a total doesn't
 * match, so the gap can be traced instead of the number being "fixed".
 */
export function TransactionsTable({
  rows,
  canConfirm,
  onConfirm,
  confirmingId,
}: {
  rows: ReconciliationTransactionRow[];
  /** Whether the viewer may confirm this row (never their own recording). */
  canConfirm?: (row: ReconciliationTransactionRow) => boolean;
  onConfirm?: (paymentId: string) => void;
  confirmingId?: string | null;
}) {
  if (rows.length === 0) {
    return <p className="text-xs text-neutral-500">No payments on record.</p>;
  }

  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[640px] text-xs">
        <thead>
          <tr className="text-left text-neutral-500">
            <th className="py-1 pr-2">Bill</th>
            <th className="py-1 pr-2">Table</th>
            <th className="py-1 pr-2">Waiter</th>
            <th className="py-1 pr-2">Method</th>
            <th className="py-1 pr-2">Ref</th>
            <th className="py-1 pr-2 text-right">Expected</th>
            <th className="py-1 pr-2">Recorded by</th>
            <th className="py-1 pr-2">Confirmed by</th>
            <th className="py-1">Time</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.paymentId} className="border-t border-soft-sage/60 align-top">
              <td className="py-1 pr-2 font-medium">#{row.billNumber}</td>
              <td className="py-1 pr-2">{row.tableNumber}</td>
              <td className="py-1 pr-2">{row.waiterName ?? "—"}</td>
              <td className="py-1 pr-2">{row.channel ?? row.methodCode}</td>
              <td className="py-1 pr-2">{row.reference ?? "—"}</td>
              <td className="py-1 pr-2 text-right">
                {formatMoney(row.expected)}
                {Number(row.refunded) > 0 && (
                  <span className="block text-[10px] text-burgundy">−{formatMoney(row.refunded)} refunded</span>
                )}
              </td>
              <td className="py-1 pr-2">{row.cashierName}</td>
              <td className="py-1 pr-2">
                {row.confirmedByName ? (
                  <span className="text-emerald-700">{row.confirmedByName}</span>
                ) : onConfirm && canConfirm?.(row) ? (
                  <button
                    className="text-sage-green underline disabled:text-neutral-300"
                    disabled={confirmingId === row.paymentId}
                    onClick={() => onConfirm(row.paymentId)}
                  >
                    {confirmingId === row.paymentId ? "Confirming..." : "Confirm received"}
                  </button>
                ) : (
                  <span className="text-amber-700">Not confirmed</span>
                )}
              </td>
              <td className="py-1 whitespace-nowrap text-neutral-500">
                {new Date(row.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
