import { useState, type ReactNode } from "react";
import { formatMoney, staffRoleLabel } from "@bit-bladi/types";
import { Button, StatusBadge } from "@bit-bladi/ui";
import { PageContainer } from "../../components/PageContainer";
import { SalesDatePicker } from "../../components/SalesDatePicker";
import { usePageHeader } from "../../lib/PageHeaderContext";
import { useRefreshOnSalesEvents } from "../../lib/useRefreshOnSalesEvents";
import {
  useCancellationReportQuery,
  useExpenseAnalyticsQuery,
  usePaymentReportQuery,
  useOnlinePaymentsQuery,
  useProductReportQuery,
  useSalesAnalyticsQuery,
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

function Figure({ label, value }: { label: string; value: string | number }) {
  return (
    <div>
      <div className="text-xs uppercase tracking-wide text-neutral-500">{label}</div>
      <div className="text-lg font-semibold text-neutral-800">{value}</div>
    </div>
  );
}

const PAYMENT_METHOD_LABELS: Record<string, string> = { CASH: "Cash", MPESA: "M-Pesa", CARD: "Card" };

/**
 * One calendar date's report (Nairobi), rebuilt from the saved orders,
 * payments, expenses and cancellation requests. Today is the live view of
 * the same report; any earlier date can be picked from the calendar.
 */
export function ReportsPage() {
  usePageHeader(
    <div className="flex w-full items-center justify-between">
      <h1 className="text-base font-semibold text-neutral-800">Reports</h1>
      <Button variant="secondary" className="print:hidden" onClick={() => window.print()}>
        Print
      </Button>
    </div>
  );
  // null = today, live (rolls over at midnight by itself); otherwise a past date.
  const [date, setDate] = useState<string | null>(null);
  const summary = useSalesAnalyticsQuery("DAILY", date);
  const expenses = useExpenseAnalyticsQuery("DAILY", date);
  const orderTypes = useSalesByOrderTypeQuery(date);
  const onlinePayments = useOnlinePaymentsQuery(date);
  const products = useProductReportQuery(date);
  const staff = useStaffReportQuery(date);
  const payments = usePaymentReportQuery(date);
  const cancellations = useCancellationReportQuery(date);
  useRefreshOnSalesEvents([["reports"], ["finance"]]);

  const today = summary.data?.today;
  const isToday = date === null || date === today;
  const shownDate = date ?? today ?? "";
  const dayLabel = summary.data?.rangeLabel ?? "";
  const onThisDate = isToday ? "today" : `on ${dayLabel}`;

  const bestSeller = products.data?.[0];
  const topRevenue = products.data?.length
    ? [...products.data].sort((a, b) => Number(b.revenue) - Number(a.revenue))[0]
    : undefined;
  const topOf = (role: string) =>
    staff.data?.filter((r) => r.role === role).sort((a, b) => Number(b.totalAmount) - Number(a.totalAmount))[0];
  const topWaiter = topOf("WAITER");
  const topCashier = topOf("CASHIER");

  // Both rows are always present (Dine-In / Online), including the zeroes:
  // "no online orders today" is a real answer a manager wants, and a row
  // that quietly vanishes is one they have to go looking for. Take Away is
  // deliberately not a row — those are ordinary menu items, and they show up
  // by name in the Product Report below.
  const orderTypeTotal = (orderTypes.data ?? []).reduce((sum, row) => sum + Number(row.total), 0);

  return (
    <PageContainer wide>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-soft-sage bg-white shadow-sm p-3">
        <div>
          <div className="text-xs font-semibold uppercase tracking-wide text-neutral-500">Report for</div>
          <div className="text-lg font-semibold text-neutral-800">
            {dayLabel}
            {isToday && dayLabel && (
              <span className="ml-2 rounded-full bg-soft-sage/60 px-2 py-0.5 align-middle text-xs font-medium text-sage-green">
                Today · live
              </span>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 print:hidden">
          <Button variant={isToday ? "primary" : "secondary"} onClick={() => setDate(null)}>
            Today
          </Button>
          <SalesDatePicker
            value={shownDate}
            today={today}
            active={!isToday}
            onChange={(value) => setDate(value === today ? null : value)}
          />
        </div>
      </div>

      <section className="mb-6 rounded-lg border border-soft-sage bg-white shadow-sm p-4">
        <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-neutral-500">Sales Summary</h2>
        <SectionBody isLoading={summary.isLoading} isError={summary.isError} isEmpty={false} emptyMessage="">
          {summary.data && (
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
              <Figure label="Gross Sales" value={formatMoney(summary.data.grossSales)} />
              <Figure label="Discounts" value={formatMoney(summary.data.discounts)} />
              <Figure label="Net Sales" value={formatMoney(summary.data.netSales)} />
              <Figure label="Transactions" value={summary.data.transactions} />
              <Figure label="Average Transaction" value={formatMoney(summary.data.averageTransaction)} />
              <Figure label="Cancelled Orders" value={summary.data.cancelledOrders} />
              <Figure label="Expenses" value={formatMoney(summary.data.expenses)} />
              <Figure label="Cash Withdrawals" value={formatMoney(summary.data.cashWithdrawals)} />
            </div>
          )}
        </SectionBody>
      </section>

      <section className="mb-6 rounded-lg border border-soft-sage bg-white shadow-sm p-4">
        <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-neutral-500">Top Performance</h2>
        <SectionBody
          isLoading={products.isLoading || staff.isLoading}
          isError={products.isError || staff.isError}
          isEmpty={!bestSeller && !topWaiter && !topCashier}
          emptyMessage={`No sales ${onThisDate}.`}
        >
          <div className="grid grid-cols-1 gap-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
            {bestSeller && (
              <Figure label="Best Seller" value={`${bestSeller.name} × ${bestSeller.quantitySold}`} />
            )}
            {topRevenue && (
              <Figure label="Top Revenue Item" value={`${topRevenue.name} · ${formatMoney(topRevenue.revenue)}`} />
            )}
            {topWaiter && (
              <Figure label="Top Waiter / Waitress" value={`${topWaiter.name} · ${formatMoney(topWaiter.totalAmount)}`} />
            )}
            {topCashier && (
              <Figure label="Top Cashier" value={`${topCashier.name} · ${formatMoney(topCashier.totalAmount)}`} />
            )}
          </div>
        </SectionBody>
      </section>

      <section className="mb-6 rounded-lg border border-soft-sage bg-white shadow-sm p-4">
        <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-neutral-500">
          Sales by Order Type
        </h2>
        <SectionBody
          isLoading={orderTypes.isLoading}
          isError={orderTypes.isError}
          isEmpty={!orderTypes.data?.length}
          emptyMessage={`No sales ${onThisDate}.`}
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
          emptyMessage={`No online orders were paid ${onThisDate}.`}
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
          emptyMessage={`No sales ${onThisDate}.`}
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
          emptyMessage={`No activity ${onThisDate}.`}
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
                  <td className="py-1">{staffRoleLabel(row.role, row.title)}</td>
                  <td className="py-1 text-right">{row.count}</td>
                  <td className="py-1 text-right">{formatMoney(row.totalAmount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-2 text-xs text-neutral-400">Waiters and waitresses: paid orders served. Cashiers: payments taken.</p>
        </SectionBody>
      </section>

      <section className="mb-6 rounded-lg border border-soft-sage bg-white shadow-sm p-4">
        <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-neutral-500">Payment Report</h2>
        <SectionBody
          isLoading={payments.isLoading}
          isError={payments.isError}
          isEmpty={!payments.data?.length}
          emptyMessage={`No payments ${onThisDate}.`}
        >
          <ul className="text-sm">
            {payments.data?.map((row) => (
              <li key={row.methodCode} className="flex justify-between border-t border-soft-sage/60 py-1">
                <span>
                  {PAYMENT_METHOD_LABELS[row.methodCode] ?? row.methodCode} ({row.count})
                </span>
                <span>{formatMoney(row.total)}</span>
              </li>
            ))}
          </ul>
        </SectionBody>
      </section>

      <section className="mb-6 rounded-lg border border-soft-sage bg-white shadow-sm p-4">
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-neutral-500">Expenses</h2>
          {expenses.data && <span className="text-sm font-semibold text-neutral-800">{formatMoney(expenses.data.totalExpenses)}</span>}
        </div>
        <SectionBody
          isLoading={expenses.isLoading}
          isError={expenses.isError}
          isEmpty={!expenses.data?.byCategory.length}
          emptyMessage={`No expenses ${onThisDate}.`}
        >
          <ul className="text-sm">
            {expenses.data?.byCategory.map((row) => (
              <li key={row.categoryName} className="flex justify-between border-t border-soft-sage/60 py-1">
                <span>{row.categoryName}</span>
                <span>{formatMoney(row.amount)}</span>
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
          emptyMessage={`No cancellation requests ${onThisDate}.`}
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
