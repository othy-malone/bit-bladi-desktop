import type { ReactNode } from "react";
import { formatMoney } from "@bit-bladi/types";
import { Button, StatusBadge } from "@bit-bladi/ui";
import { PageContainer } from "../../components/PageContainer";
import { usePageHeader } from "../../lib/PageHeaderContext";
import {
  useCancellationReportQuery,
  usePaymentReportQuery,
  useOnlinePaymentsQuery,
  useProductReportQuery,
  useSalesByOrderTypeQuery,
  useStaffReportQuery,
} from "../../lib/managerQueries";

/** Loading/error take priority over the empty-data message, so a failed or in-flight report can't look identical to a genuinely empty one. */
function SectionBody({
  isLoading,
  isError,
  isEmpty,
  emptyMessage,
  children,
}: {
  isLoading: boolean;
  isError: boolean;
  isEmpty: boolean;
  emptyMessage: string;
  children: ReactNode;
}) {
  if (isLoading) return <p className="text-sm text-neutral-500">Loading...</p>;
  if (isError) {
    return (
      <p className="rounded-lg bg-red-50 p-3 text-sm text-red-700" role="alert">
        Couldn't load this report.
      </p>
    );
  }
  if (isEmpty) return <p className="text-sm text-neutral-500">{emptyMessage}</p>;
  return <>{children}</>;
}

export function ReportsPage() {
  usePageHeader(
    <div className="flex w-full items-center justify-between">
      <h1 className="text-base font-semibold text-neutral-800">Reports</h1>
      <Button variant="secondary" className="print:hidden" onClick={() => window.print()}>
        Print
      </Button>
    </div>
  );
  const orderTypes = useSalesByOrderTypeQuery();
  const onlinePayments = useOnlinePaymentsQuery();
  const products = useProductReportQuery();
  const staff = useStaffReportQuery();
  const payments = usePaymentReportQuery();
  const cancellations = useCancellationReportQuery();

  // Both rows are always present (Dine-In / Online), including the zeroes:
  // "no online orders today" is a real answer a manager wants, and a row
  // that quietly vanishes is one they have to go looking for. Take Away is
  // deliberately not a row — those are ordinary menu items, and they show up
  // by name in the Product Report below.
  const orderTypeTotal = (orderTypes.data ?? []).reduce((sum, row) => sum + Number(row.total), 0);

  return (
    <PageContainer wide>
      <section className="mb-6 rounded-lg border border-soft-sage bg-white shadow-sm p-4">
        <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-neutral-500">
          Sales by Order Type
        </h2>
        <SectionBody
          isLoading={orderTypes.isLoading}
          isError={orderTypes.isError}
          isEmpty={!orderTypes.data?.length}
          emptyMessage="No sales yet today."
        >
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-soft-sage text-left text-neutral-500">
                <th className="py-1">Order Type</th>
                <th className="py-1 text-right">Orders</th>
                <th className="py-1 text-right">Total</th>
              </tr>
            </thead>
            <tbody>
              {orderTypes.data?.map((row) => (
                <tr key={row.kind} className="border-b border-soft-sage/60">
                  <td className="py-1">{row.label}</td>
                  <td className="py-1 text-right">{row.orderCount}</td>
                  <td className="py-1 text-right">{formatMoney(row.total)}</td>
                </tr>
              ))}
              <tr className="font-semibold">
                <td className="py-1">Total</td>
                <td className="py-1 text-right">
                  {(orderTypes.data ?? []).reduce((sum, row) => sum + row.orderCount, 0)}
                </td>
                <td className="py-1 text-right">{formatMoney(orderTypeTotal.toFixed(2))}</td>
              </tr>
            </tbody>
          </table>
        </SectionBody>
      </section>

      <section className="mb-6 rounded-lg border border-soft-sage bg-white shadow-sm p-4">
        <h2 className="mb-1 text-sm font-semibold uppercase tracking-wide text-neutral-500">
          Online Orders — Where the Money Arrived
        </h2>
        <p className="mb-2 text-xs text-neutral-500">
          Payments taken on online orders, by method. Already counted once in the totals above — this is a
          breakdown of them, not extra money.
        </p>
        <SectionBody
          isLoading={onlinePayments.isLoading}
          isError={onlinePayments.isError}
          isEmpty={!onlinePayments.data?.length}
          emptyMessage="No online orders have been paid yet today."
        >
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-soft-sage text-left text-neutral-500">
                <th className="py-1">Received as</th>
                <th className="py-1 text-right">Payments</th>
                <th className="py-1 text-right">Total</th>
              </tr>
            </thead>
            <tbody>
              {onlinePayments.data?.map((row) => (
                <tr key={row.methodCode} className="border-b border-soft-sage/60">
                  <td className="py-1">
                    {row.label}
                    {row.isOffCounter && (
                      <span className="ml-1 text-xs text-neutral-400">(not in the drawer)</span>
                    )}
                  </td>
                  <td className="py-1 text-right">{row.count}</td>
                  <td className="py-1 text-right">{formatMoney(row.total)}</td>
                </tr>
              ))}
              <tr className="font-semibold">
                <td className="py-1">Total online takings</td>
                <td className="py-1 text-right">
                  {(onlinePayments.data ?? []).reduce((sum, r) => sum + r.count, 0)}
                </td>
                <td className="py-1 text-right">
                  {formatMoney(
                    (onlinePayments.data ?? []).reduce((sum, r) => sum + Number(r.total), 0).toFixed(2)
                  )}
                </td>
              </tr>
            </tbody>
          </table>
        </SectionBody>
      </section>

      <section className="mb-6 rounded-lg border border-soft-sage bg-white shadow-sm p-4">
        <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-neutral-500">Product Report</h2>
        <SectionBody
          isLoading={products.isLoading}
          isError={products.isError}
          isEmpty={!products.data?.length}
          emptyMessage="No sales yet today."
        >
          <div className="overflow-x-auto print:overflow-visible">
            <table className="w-full min-w-[420px] text-sm">
              <thead>
                <tr className="text-left text-neutral-500">
                  <th className="pb-1 pr-4">Item</th>
                  <th className="pb-1 text-right">Qty Sold</th>
                  <th className="pb-1 text-right">Revenue</th>
                </tr>
              </thead>
              <tbody>
                {products.data?.map((row) => (
                  <tr key={row.name} className="border-t border-soft-sage/60">
                    <td className="whitespace-nowrap py-1 pr-4">{row.name}</td>
                    <td className="py-1 text-right">{row.quantitySold}</td>
                    <td className="py-1 text-right">{formatMoney(row.revenue)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </SectionBody>
      </section>

      <section className="mb-6 rounded-lg border border-soft-sage bg-white shadow-sm p-4">
        <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-neutral-500">Staff Report</h2>
        <SectionBody
          isLoading={staff.isLoading}
          isError={staff.isError}
          isEmpty={!staff.data?.length}
          emptyMessage="No activity yet today."
        >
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
              {staff.data?.map((row) => (
                <tr key={`${row.role}-${row.userId}`} className="border-t border-soft-sage/60">
                  <td className="py-1">{row.name}</td>
                  <td className="py-1">{row.role}</td>
                  <td className="py-1 text-right">{row.count}</td>
                  <td className="py-1 text-right">{formatMoney(row.totalAmount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </SectionBody>
      </section>

      <section className="mb-6 rounded-lg border border-soft-sage bg-white shadow-sm p-4">
        <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-neutral-500">Payment Report</h2>
        <SectionBody
          isLoading={payments.isLoading}
          isError={payments.isError}
          isEmpty={!payments.data?.length}
          emptyMessage="No payments yet today."
        >
          <ul className="text-sm">
            {payments.data?.map((row) => (
              <li key={row.methodCode} className="flex justify-between border-t border-soft-sage/60 py-1">
                <span>
                  {row.methodCode} ({row.count})
                </span>
                <span>{formatMoney(row.total)}</span>
              </li>
            ))}
          </ul>
        </SectionBody>
      </section>

      <section className="rounded-lg border border-soft-sage bg-white shadow-sm p-4">
        <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-neutral-500">
          Cancellation Report
        </h2>
        <SectionBody
          isLoading={cancellations.isLoading}
          isError={cancellations.isError}
          isEmpty={!cancellations.data?.length}
          emptyMessage="No cancellation requests recorded."
        >
          <div className="space-y-2 text-sm">
            {cancellations.data?.map((row, i) => (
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
        </SectionBody>
      </section>
    </PageContainer>
  );
}
