import { formatMoney } from "@bit-bladi/types";
import { Button, StatusBadge } from "@bit-bladi/ui";
import { ManagerLayout } from "../../components/ManagerLayout";
import {
  useCancellationReportQuery,
  usePaymentReportQuery,
  useProductReportQuery,
  useStaffReportQuery,
} from "../../lib/managerQueries";

export function ReportsPage() {
  const products = useProductReportQuery();
  const staff = useStaffReportQuery();
  const payments = usePaymentReportQuery();
  const cancellations = useCancellationReportQuery();

  return (
    <ManagerLayout>
      <div className="mb-4 flex items-center justify-between">
        <h1 className="text-lg font-semibold text-neutral-800">Reports</h1>
        <Button variant="secondary" onClick={() => window.print()}>
          Print
        </Button>
      </div>

      <section className="mb-6 rounded-lg border border-soft-sage bg-white p-4">
        <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-neutral-500">Product Report</h2>
        {products.data?.length ? (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-neutral-500">
                <th className="pb-1">Item</th>
                <th className="pb-1 text-right">Qty Sold</th>
                <th className="pb-1 text-right">Revenue</th>
              </tr>
            </thead>
            <tbody>
              {products.data.map((row) => (
                <tr key={row.name} className="border-t border-soft-sage/60">
                  <td className="py-1">{row.name}</td>
                  <td className="py-1 text-right">{row.quantitySold}</td>
                  <td className="py-1 text-right">{formatMoney(row.revenue)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="text-sm text-neutral-500">No sales yet today.</p>
        )}
      </section>

      <section className="mb-6 rounded-lg border border-soft-sage bg-white p-4">
        <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-neutral-500">Staff Report</h2>
        {staff.data?.length ? (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-neutral-500">
                <th className="pb-1">Name</th>
                <th className="pb-1">Role</th>
                <th className="pb-1 text-right">Count</th>
                <th className="pb-1 text-right">Total</th>
              </tr>
            </thead>
            <tbody>
              {staff.data.map((row) => (
                <tr key={`${row.role}-${row.userId}`} className="border-t border-soft-sage/60">
                  <td className="py-1">{row.name}</td>
                  <td className="py-1">{row.role}</td>
                  <td className="py-1 text-right">{row.count}</td>
                  <td className="py-1 text-right">{formatMoney(row.totalAmount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="text-sm text-neutral-500">No activity yet today.</p>
        )}
      </section>

      <section className="mb-6 rounded-lg border border-soft-sage bg-white p-4">
        <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-neutral-500">Payment Report</h2>
        {payments.data?.length ? (
          <ul className="text-sm">
            {payments.data.map((row) => (
              <li key={row.methodCode} className="flex justify-between border-t border-soft-sage/60 py-1">
                <span>
                  {row.methodCode} ({row.count})
                </span>
                <span>{formatMoney(row.total)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-neutral-500">No payments yet today.</p>
        )}
      </section>

      <section className="rounded-lg border border-soft-sage bg-white p-4">
        <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-neutral-500">
          Cancellation Report
        </h2>
        {cancellations.data?.length ? (
          <div className="space-y-2 text-sm">
            {cancellations.data.map((row, i) => (
              <div key={i} className="border-t border-soft-sage/60 pt-2 first:border-0 first:pt-0">
                <div className="flex items-center justify-between">
                  <span>
                    Order #{row.orderNumber} · Table {row.tableNumber}
                  </span>
                  <StatusBadge status={row.status} />
                </div>
                <p className="text-neutral-500">
                  {row.requestedByName} · {row.reason}
                  {row.decidedByName ? ` · decided by ${row.decidedByName}` : ""}
                </p>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-sm text-neutral-500">No cancellation requests recorded.</p>
        )}
      </section>
    </ManagerLayout>
  );
}
