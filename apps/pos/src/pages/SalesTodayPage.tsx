import { formatMoney } from "@bit-bladi/types";
import { PageContainer } from "../components/PageContainer";
import { usePageHeader } from "../lib/PageHeaderContext";
import { useDailySummaryQuery } from "../lib/queries";

function StatCard({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="rounded-lg border border-soft-sage bg-white shadow-sm p-4">
      <div className="text-xs uppercase tracking-wide text-neutral-500">{label}</div>
      <div className="mt-1 text-2xl font-semibold text-neutral-800">{value}</div>
    </div>
  );
}

/** Cashier-facing view of today's sales (VIEW_DAILY_SALES) — narrower than the manager Dashboard/Reports pages, just what a cashier needs to see. */
export function SalesTodayPage() {
  usePageHeader(<h1 className="text-base font-semibold text-neutral-800">Sales Today</h1>);
  const summary = useDailySummaryQuery();

  return (
    <PageContainer>
      <div className="mx-auto max-w-xl">
        {summary.isLoading && <p className="text-neutral-500">Loading today's numbers...</p>}
        {summary.isError && (
          <p className="rounded-lg bg-red-50 p-4 text-red-700" role="alert">
            Couldn't load today's sales.
          </p>
        )}

        {summary.data && (
          <>
            <div className="mb-6 grid grid-cols-2 gap-3">
              <StatCard label="Sales Today" value={formatMoney(summary.data.totalSales)} />
              <StatCard label="Transactions" value={summary.data.totalTransactions} />
            </div>

            <div className="rounded-lg border border-soft-sage bg-white shadow-sm p-4">
              <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-neutral-500">
                Payment Breakdown
              </h2>
              {summary.data.paymentBreakdown.length === 0 ? (
                <p className="text-sm text-neutral-500">No payments recorded yet today.</p>
              ) : (
                <ul className="text-sm">
                  {summary.data.paymentBreakdown.map((row) => (
                    <li key={row.methodCode} className="flex justify-between py-1">
                      <span>{row.methodCode}</span>
                      <span>{formatMoney(row.total)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </>
        )}
      </div>
    </PageContainer>
  );
}
