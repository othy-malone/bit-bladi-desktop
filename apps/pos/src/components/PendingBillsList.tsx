import { Link } from "react-router-dom";
import { formatMoney } from "@bit-bladi/types";
import type { PendingBillRow, PendingPrintedBillRow } from "@bit-bladi/types";

/** Outstanding (part-paid) or missing (nothing recorded) bills on a shift. */
export function ShiftBillsList({ bills, emptyText }: { bills: PendingBillRow[]; emptyText: string }) {
  if (bills.length === 0) {
    return <p className="text-xs text-neutral-500">{emptyText}</p>;
  }
  return (
    <ul className="space-y-2">
      {bills.map((bill) => (
        <li key={bill.billId} className="rounded-lg bg-neutral-50 p-2 text-xs text-neutral-700">
          <p className="font-medium">
            Bill #{bill.billNumber} · Order {bill.orderNumbers.map((n) => `#${n}`).join(", ")} · Table {bill.tableNumber}
          </p>
          <p>Waiter: {bill.waiterName ?? "—"}</p>
          <p>
            Amount due {formatMoney(bill.total)} · Received {formatMoney(bill.amountPaid)} ·{" "}
            <span className="font-semibold text-red-700">Owing {formatMoney(bill.balance)}</span>
          </p>
          {bill.recordedByNames.length > 0 && <p>Recorded by: {bill.recordedByNames.join(", ")}</p>}
          <p>
            Printed: {bill.billPrintedAt ? new Date(bill.billPrintedAt).toLocaleString() : "not printed"} · Payment:{" "}
            {bill.paymentStatus === "NOT_CONFIRMED" ? "NOTHING RECORDED" : "PART-PAID"}
          </p>
        </li>
      ))}
    </ul>
  );
}

/**
 * Printed bills the customer hasn't paid yet, restaurant-wide. Printing a
 * bill never means it was paid — each row links straight to settling it.
 */
export function PendingPrintedBillsList({
  rows,
  canOpen,
  emptyText = "No printed bills are waiting for payment.",
}: {
  rows: PendingPrintedBillRow[];
  canOpen: boolean;
  emptyText?: string;
}) {
  if (rows.length === 0) {
    return <p className="text-xs text-neutral-500">{emptyText}</p>;
  }
  return (
    <ul className="space-y-2">
      {rows.map((row) => (
        <li
          key={row.tableSessionId}
          className="flex flex-wrap items-start justify-between gap-2 rounded-lg bg-neutral-50 p-2 text-xs text-neutral-700"
        >
          <div>
            <p className="font-medium">
              {row.billNumber !== null ? `Bill #${row.billNumber}` : "Bill not opened at the till yet"} · Table{" "}
              {row.tableNumber}
            </p>
            <p>
              Order {row.orderNumbers.map((n) => `#${n}`).join(", ")} · Waiter: {row.waiterName ?? "—"}
            </p>
            <p>
              Amount {formatMoney(row.amount)}
              {Number(row.amountPaid) > 0 && ` · Received ${formatMoney(row.amountPaid)} · Owing ${formatMoney(row.balance)}`}
            </p>
            <p>
              Printed {new Date(row.printedAt).toLocaleString()}
              {row.printedByName ? ` by ${row.printedByName}` : ""} ·{" "}
              <span className="font-semibold text-amber-800">
                {row.paymentStatus === "UNPAID" ? "NOT PAID" : "PART-PAID"}
              </span>
            </p>
          </div>
          {canOpen && (
            <Link
              // An online order's bill is opened by session: the ONLINE
              // pseudo-table holds several at once, so the table id can't
              // pick one.
              to={row.kind === "DINE_IN" ? `/bills/${row.tableId}` : `/bills/session/${row.tableSessionId}`}
              className="rounded-md bg-sage-green px-3 py-1.5 font-medium text-white"
            >
              Open bill
            </Link>
          )}
        </li>
      ))}
    </ul>
  );
}
