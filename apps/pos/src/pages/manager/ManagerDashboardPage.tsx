import { useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { formatMoney } from "@bit-bladi/types";
import type { AnalyticsPeriod, ExpenseSeriesPointDto, SalesSeriesPointDto } from "@bit-bladi/types";
import { Button } from "@bit-bladi/ui";
import { PageContainer } from "../../components/PageContainer";
import { usePageHeader } from "../../lib/PageHeaderContext";
import { useAuth } from "../../lib/AuthContext";
import { useRefreshOnSalesEvents } from "../../lib/useRefreshOnSalesEvents";
import { SalesDatePicker } from "../../components/SalesDatePicker";
import { fetchBusinessDayPdf } from "../../lib/receiptPdf";
import { usePdfPreview } from "../../lib/usePdfPreview";
import { PdfPreviewOverlay } from "../../components/PdfPreviewOverlay";
import {
  useCashBalanceQuery,
  useCloseBusinessDayMutation,
  useCurrentBusinessDayQuery,
  useExpenseAnalyticsQuery,
  useExpensesQuery,
  useOpenBusinessDayMutation,
  usePaymentBalancesQuery,
  useSalesAnalyticsQuery,
  useWithdrawalsQuery,
} from "../../lib/managerQueries";

const PERIODS: { value: AnalyticsPeriod; label: string }[] = [
  { value: "DAILY", label: "Today" },
  { value: "WEEKLY", label: "Week" },
  { value: "MONTHLY", label: "Month" },
  { value: "YEARLY", label: "Year" },
];

function StatCard({ label, value, hint }: { label: string; value: string | number; hint?: string }) {
  return (
    <div className="rounded-lg border border-soft-sage bg-white shadow-sm p-4">
      <div className="text-xs uppercase tracking-wide text-neutral-500">{label}</div>
      <div className="mt-1 text-2xl font-semibold text-neutral-800">{value}</div>
      {hint && <div className="mt-0.5 text-xs text-neutral-400">{hint}</div>}
    </div>
  );
}

const KPI_ICONS = {
  cash: <path d="M3 6h18v12H3zM7 12h.01M17 12h.01M12 9a3 3 0 100 6 3 3 0 000-6z" />,
  mpesa: <><rect x="4" y="3" width="16" height="18" rx="2" /><path d="M9 7h6M9 11h6M9 15h3" /></>,
  card: <><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3 10h18M7 15h4" /></>,
  total: <path d="M4 19h4l9-9-4-4-9 9z M14 6l4 4" />,
} as const;

/**
 * Colorful icon-badge summary tile (§ product decision 2026-09-09, matching
 * the reference dashboard's KPI-card layout) — stays inside the existing
 * brand palette (sage/eucalyptus/burgundy/blush) rather than the
 * reference's own arbitrary purple/blue/cyan hues, so this reads as one
 * system with the rest of the app instead of a second, unrelated palette.
 */
function KpiTile({
  icon,
  tone,
  label,
  value,
}: {
  icon: keyof typeof KPI_ICONS;
  tone: "sage" | "eucalyptus" | "blush" | "burgundy";
  label: string;
  value: string;
}) {
  const toneClasses: Record<typeof tone, string> = {
    sage: "bg-sage-green text-white",
    eucalyptus: "bg-soft-sage text-sage-green",
    blush: "bg-blush text-burgundy",
    burgundy: "bg-burgundy text-white",
  };
  return (
    <div className="rounded-xl border border-soft-sage bg-white shadow-sm p-4">
      <div className={`flex h-10 w-10 items-center justify-center rounded-xl ${toneClasses[tone]}`}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          {KPI_ICONS[icon]}
        </svg>
      </div>
      <div className="mt-3 text-xs uppercase tracking-wide text-neutral-500">{label}</div>
      <div className="mt-1 text-2xl font-bold text-neutral-800">{value}</div>
    </div>
  );
}

function tickIntervalFor(count: number): number {
  return Math.max(0, Math.ceil(count / 8) - 1);
}

function SalesChart({ series }: { series: SalesSeriesPointDto[] }) {
  const data = series.map((p) => ({ label: p.label, gross: Number(p.gross), net: Number(p.net) }));
  return (
    <ResponsiveContainer width="100%" height={260}>
      <BarChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="#E5E7EB" vertical={false} />
        <XAxis dataKey="label" tick={{ fontSize: 11, fill: "#6B7280" }} interval={tickIntervalFor(data.length)} />
        <YAxis tick={{ fontSize: 11, fill: "#6B7280" }} width={48} tickFormatter={(v) => formatMoney(v, { withSymbol: false })} />
        <Tooltip
          formatter={(value, name) => [formatMoney(Number(value)), name === "gross" ? "Gross Sales" : "Net Sales"]}
          labelStyle={{ color: "#374151", fontWeight: 600 }}
          contentStyle={{ borderRadius: 8, borderColor: "#829F8B" }}
        />
        <Bar dataKey="gross" name="gross" fill="#829F8B" radius={[3, 3, 0, 0]} />
        <Bar dataKey="net" name="net" fill="#5B786D" radius={[3, 3, 0, 0]} />
      </BarChart>
    </ResponsiveContainer>
  );
}

function ExpenseChart({ series }: { series: ExpenseSeriesPointDto[] }) {
  const data = series.map((p) => ({ label: p.label, amount: Number(p.amount) }));
  return (
    <ResponsiveContainer width="100%" height={220}>
      <BarChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="#E5E7EB" vertical={false} />
        <XAxis dataKey="label" tick={{ fontSize: 11, fill: "#6B7280" }} interval={tickIntervalFor(data.length)} />
        <YAxis tick={{ fontSize: 11, fill: "#6B7280" }} width={48} tickFormatter={(v) => formatMoney(v, { withSymbol: false })} />
        <Tooltip
          formatter={(value) => [formatMoney(Number(value)), "Expenses"]}
          labelStyle={{ color: "#374151", fontWeight: 600 }}
          contentStyle={{ borderRadius: 8, borderColor: "#829F8B" }}
        />
        <Bar dataKey="amount" name="amount" fill="#E3C2BF" radius={[3, 3, 0, 0]} />
      </BarChart>
    </ResponsiveContainer>
  );
}

function BreakdownRow({ label, amount, percentage }: { label: string; amount: string; percentage: number }) {
  return (
    <div className="py-1.5">
      <div className="flex items-center justify-between text-sm">
        <span className="text-neutral-700">{label}</span>
        <span className="text-neutral-800">
          {formatMoney(amount)} <span className="text-neutral-400">({percentage}%)</span>
        </span>
      </div>
      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-soft-sage/40">
        <div className="h-full rounded-full bg-sage-green" style={{ width: `${Math.min(100, percentage)}%` }} />
      </div>
    </div>
  );
}

/**
 * The current, all-time actual balance in each payment channel (§ Payment
 * Balances) — deliberately independent of the Today/Week/Month/Year period
 * tabs above/below it (see usePaymentBalancesQuery/PaymentBalancesDto):
 * this is "what the business actually has right now," not a per-period
 * figure (product decision 2026-09-07 — replaces the old "Owner
 * Balance"/"Remaining Business Earnings" card, which is removed entirely).
 *
 * Total Revenue = Cash + M-Pesa + Card + Paid Online — the four tiles added
 * up (§ 2026-09-19; it used to stop at the three drawer rails, leaving Paid
 * Online off the headline figure entirely). The name is looser than it
 * sounds: the three drawer tiles are already net of every expense and
 * withdrawal, so this is what the business holds plus what the platform
 * holds, not gross takings. See PaymentBalancesDto.
 *
 * Nothing is double-counted: the server sums the payment records, and each
 * payment lands in exactly one of the four. An online order settled in cash
 * at the door is an ordinary CASH payment carrying an "Online Cash" channel
 * — already inside the Cash tile, never added again.
 */
function PaymentBalancesCard() {
  const balances = usePaymentBalancesQuery();
  if (!balances.data) return null;
  return (
    <div className="mb-6">
      <div className="mb-2 flex items-baseline justify-between">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-neutral-500">Payment Balances</h2>
        <p className="text-xs text-neutral-400">Current actual balances — not affected by the period selector below.</p>
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        <KpiTile icon="cash" tone="sage" label="Cash" value={formatMoney(balances.data.cash)} />
        <KpiTile icon="mpesa" tone="eucalyptus" label="M-Pesa" value={formatMoney(balances.data.mpesa)} />
        <KpiTile icon="card" tone="blush" label="Card" value={formatMoney(balances.data.card)} />
        <KpiTile icon="total" tone="eucalyptus" label="Paid Online" value={formatMoney(balances.data.onlinePaid)} />
        <KpiTile icon="total" tone="burgundy" label="Total Revenue" value={formatMoney(balances.data.total)} />
      </div>
      <p className="mt-2 text-xs text-neutral-400">
        Total Revenue is Cash + M-Pesa + Card + Paid Online. Online orders settled at the counter are
        already inside Cash, M-Pesa or Card — they are not counted again.
      </p>
    </div>
  );
}

const PAYMENT_METHOD_LABELS: Record<string, string> = {
  CASH: "Cash",
  MPESA: "M-Pesa",
  CARD: "Card",
  ONLINE: "Paid Online",
};

function BusinessDayBar() {
  const { accessToken } = useAuth();
  const businessDay = useCurrentBusinessDayQuery();
  const cashBalance = useCashBalanceQuery();
  const openDay = useOpenBusinessDayMutation();
  const closeDay = useCloseBusinessDayMutation();
  const [openingCashInput, setOpeningCashInput] = useState("");
  const [showCloseFlow, setShowCloseFlow] = useState(false);
  const [actualCashInput, setActualCashInput] = useState("");
  const [justClosed, setJustClosed] = useState<{ id: string; expectedCash: string; actualCashCounted: string; cashDifference: string } | null>(null);
  const pdfPreview = usePdfPreview();

  return (
    <div className="mb-6 rounded-lg border border-soft-sage bg-white shadow-sm p-4">
      {!businessDay.data && (
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <div className="text-sm text-neutral-600">No business day is open — orders cannot be taken.</div>
            <label className="mt-2 block">
              <span className="mb-1 block text-xs font-medium text-neutral-500">Opening Cash (float in the till)</span>
              <input
                type="number"
                min="0"
                inputMode="decimal"
                value={openingCashInput}
                onChange={(e) => setOpeningCashInput(e.target.value)}
                placeholder="0"
                className="min-h-11 w-48 rounded-lg border border-soft-sage px-3 py-2 focus:outline-none focus:ring-2 focus:ring-sage-green"
              />
            </label>
          </div>
          <Button
            variant="primary"
            onClick={() => openDay.mutate(openingCashInput ? Number(openingCashInput) : 0)}
            disabled={openDay.isPending}
          >
            {openDay.isPending ? "Opening..." : "Open Business Day"}
          </Button>
        </div>
      )}

      {businessDay.data && (
        <div className="flex items-center justify-between">
          <div className="text-sm text-neutral-600">
            Business day open since {new Date(businessDay.data.openedAt).toLocaleString()}
          </div>
          {!showCloseFlow && (
            <Button variant="secondary" onClick={() => setShowCloseFlow(true)}>
              Close Business Day
            </Button>
          )}
        </div>
      )}

      {businessDay.data && showCloseFlow && cashBalance.data && (
        <div className="mt-4 rounded-lg bg-warm-white p-3">
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-neutral-500">Expected Cash</h3>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-3">
            <div className="flex justify-between sm:block">
              <dt className="text-neutral-500">Opening Cash</dt>
              <dd className="text-neutral-800">{formatMoney(cashBalance.data.openingCash)}</dd>
            </div>
            <div className="flex justify-between sm:block">
              <dt className="text-neutral-500">+ Cash Sales</dt>
              <dd className="text-neutral-800">{formatMoney(cashBalance.data.cashSales)}</dd>
            </div>
            <div className="flex justify-between sm:block">
              <dt className="text-neutral-500">+ Other Cash Income</dt>
              <dd className="text-neutral-800">{formatMoney(cashBalance.data.otherCashIncome)}</dd>
            </div>
            <div className="flex justify-between sm:block">
              <dt className="text-neutral-500">− Cash Expenses</dt>
              <dd className="text-neutral-800">{formatMoney(cashBalance.data.cashExpenses)}</dd>
            </div>
            <div className="flex justify-between sm:block">
              <dt className="text-neutral-500">− Cash Withdrawals</dt>
              <dd className="text-neutral-800">{formatMoney(cashBalance.data.cashWithdrawals)}</dd>
            </div>
            <div className="flex justify-between border-t border-soft-sage pt-1 font-semibold sm:block sm:border-0 sm:pt-0">
              <dt className="text-neutral-700">= Expected Cash</dt>
              <dd className="text-neutral-900">{formatMoney(cashBalance.data.expectedCash)}</dd>
            </div>
          </dl>

          <label className="mt-3 block max-w-xs">
            <span className="mb-1 block text-xs font-medium text-neutral-500">Actual Cash Counted</span>
            <input
              type="number"
              min="0"
              inputMode="decimal"
              value={actualCashInput}
              onChange={(e) => setActualCashInput(e.target.value)}
              placeholder="0"
              className="min-h-11 w-full rounded-lg border border-soft-sage px-3 py-2 focus:outline-none focus:ring-2 focus:ring-sage-green"
            />
          </label>

          <div className="mt-3 flex items-center gap-2">
            <Button
              variant="danger"
              onClick={() =>
                closeDay.mutate(actualCashInput ? Number(actualCashInput) : undefined, {
                  onSuccess: (data) => {
                    setJustClosed({
                      id: data.id,
                      expectedCash: data.expectedCash ?? "0",
                      actualCashCounted: data.actualCashCounted ?? "0",
                      cashDifference: data.cashDifference ?? "0",
                    });
                    setShowCloseFlow(false);
                  },
                })
              }
              disabled={closeDay.isPending}
            >
              {closeDay.isPending ? "Closing..." : "Confirm Close"}
            </Button>
            <Button variant="ghost" onClick={() => setShowCloseFlow(false)}>
              Cancel
            </Button>
          </div>
        </div>
      )}

      {justClosed && (
        <div className="mt-3 rounded-md bg-emerald-50 p-3 text-sm text-emerald-800">
          <div className="flex items-center justify-between">
            <span>Business day closed.</span>
            <button
              className="underline"
              onClick={async () => {
                if (!accessToken) return;
                const url = await fetchBusinessDayPdf(justClosed.id, accessToken);
                pdfPreview.open(url, "Business Day Report");
              }}
            >
              Download Report PDF
            </button>
          </div>
          {Number(justClosed.cashDifference) !== 0 && (
            <div
              className={`mt-2 rounded-md p-2 font-medium ${
                Number(justClosed.cashDifference) < 0 ? "bg-red-100 text-red-800" : "bg-amber-100 text-amber-800"
              }`}
            >
              {Number(justClosed.cashDifference) < 0 ? "Cash shortage" : "Cash excess"} of{" "}
              {formatMoney(Math.abs(Number(justClosed.cashDifference)))} — expected {formatMoney(justClosed.expectedCash)}, counted{" "}
              {formatMoney(justClosed.actualCashCounted)}.
            </div>
          )}
        </div>
      )}

      {pdfPreview.preview && (
        <PdfPreviewOverlay url={pdfPreview.preview.url} title={pdfPreview.preview.title} onBack={pdfPreview.close} />
      )}
    </div>
  );
}

export function ManagerDashboardPage() {
  usePageHeader(<h1 className="text-base font-semibold text-neutral-800">Dashboard</h1>);
  const [period, setPeriod] = useState<AnalyticsPeriod>("DAILY");
  // A specific past sales date (YYYY-MM-DD, restaurant-local), or null for
  // the live current period — so "Today" rolls over at midnight by itself.
  const [salesDate, setSalesDate] = useState<string | null>(null);
  const sales = useSalesAnalyticsQuery(period, salesDate);
  const expenseAnalytics = useExpenseAnalyticsQuery(period, salesDate);
  const recentExpenses = useExpensesQuery({});
  const recentWithdrawals = useWithdrawalsQuery({});
  const today = sales.data?.today;
  const shownDate = salesDate ?? (period === "DAILY" ? sales.data?.startDate : undefined) ?? "";

  // A payment, void, refund or cancellation refreshes the figures at once;
  // the queries' own once-a-minute polling covers a dropped socket (§11).
  useRefreshOnSalesEvents([["finance"]]);

  const choosePeriod = (value: AnalyticsPeriod) => {
    setPeriod(value);
    setSalesDate(null);
  };
  const chooseDate = (value: string) => {
    setPeriod("DAILY");
    setSalesDate(value === today ? null : value);
  };

  return (
    <PageContainer wide>
      <BusinessDayBar />

      <PaymentBalancesCard />

      <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-neutral-400">Analytics</h2>
      <div className="mb-4 flex flex-wrap items-stretch gap-2">
        <div className="flex min-w-[16rem] flex-1 gap-1 rounded-lg border border-soft-sage bg-white shadow-sm p-1">
          {PERIODS.map((p) => {
            const active = period === p.value && salesDate === null;
            return (
              <button
                key={p.value}
                onClick={() => choosePeriod(p.value)}
                className={`min-h-9 flex-1 rounded-md text-sm font-medium transition ${
                  active ? "bg-sage-green text-white" : "text-neutral-600 hover:bg-soft-sage/40"
                }`}
              >
                {p.label}
              </button>
            );
          })}
        </div>
        <SalesDatePicker value={shownDate} today={today} active={salesDate !== null} onChange={chooseDate} />
      </div>

      {sales.isLoading && <p className="text-neutral-500">Loading sales analytics...</p>}
      {sales.isError && (
        <p className="mb-4 rounded-lg bg-red-50 p-4 text-red-700" role="alert">
          Couldn't load sales analytics.
        </p>
      )}

      {sales.data && (
        <>
          <div className="mb-6 rounded-lg border border-soft-sage bg-white shadow-sm p-4">
            <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold uppercase tracking-wide text-neutral-500">Sales</h2>
                <div className="text-base font-semibold text-neutral-800">
                  {sales.data.rangeLabel}
                  {period === "DAILY" && sales.data.startDate === sales.data.today && (
                    <span className="ml-2 rounded-full bg-soft-sage/60 px-2 py-0.5 align-middle text-xs font-medium text-sage-green">
                      Today · live
                    </span>
                  )}
                </div>
              </div>
              <div className="text-right">
                <div className="text-2xl font-bold text-neutral-800">{formatMoney(sales.data.netSales)}</div>
                <div className="text-xs text-neutral-400">net sales</div>
              </div>
            </div>
            <SalesChart series={sales.data.series} />
          </div>

          <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <StatCard label="Gross Sales" value={formatMoney(sales.data.grossSales)} />
            <StatCard label="Discounts" value={formatMoney(sales.data.discounts)} />
            <StatCard label="Net Sales" value={formatMoney(sales.data.netSales)} />
            <StatCard label="Transactions" value={sales.data.transactions} />
            <StatCard label="Average Transaction" value={formatMoney(sales.data.averageTransaction)} />
            <StatCard label="Cancelled Orders" value={sales.data.cancelledOrders} />
            <StatCard label="Expenses" value={formatMoney(sales.data.expenses)} />
            <StatCard label="Cash Withdrawals" value={formatMoney(sales.data.cashWithdrawals)} />
          </div>

          <div className="mb-6 grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="rounded-lg border border-soft-sage bg-white shadow-sm p-4">
              <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-neutral-500">Payment Breakdown</h2>
              {sales.data.paymentBreakdown.length === 0 ? (
                <p className="text-sm text-neutral-500">No payments recorded for this period.</p>
              ) : (
                sales.data.paymentBreakdown.map((row) => (
                  <BreakdownRow
                    key={row.methodCode}
                    label={PAYMENT_METHOD_LABELS[row.methodCode] ?? row.methodCode}
                    amount={row.amount}
                    percentage={row.percentage}
                  />
                ))
              )}
            </div>

            <div className="rounded-lg border border-soft-sage bg-white shadow-sm p-4">
              <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-neutral-500">Top Selling Items</h2>
              {sales.data.topSellingItems.length === 0 ? (
                <p className="text-sm text-neutral-500">No items sold in this period.</p>
              ) : (
                <ul className="text-sm">
                  {sales.data.topSellingItems.map((item) => (
                    <li key={item.name} className="flex justify-between py-1">
                      <span>
                        {item.name} × {item.quantity}
                      </span>
                      <span>{formatMoney(item.revenue)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </>
      )}

      {expenseAnalytics.data && (
        <div className="mb-6 grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="rounded-lg border border-soft-sage bg-white shadow-sm p-4">
            <div className="mb-2 flex items-center justify-between">
              <h2 className="text-sm font-semibold uppercase tracking-wide text-neutral-500">Expenses</h2>
              <span className="text-xs text-neutral-400">{formatMoney(expenseAnalytics.data.totalExpenses)} total</span>
            </div>
            <ExpenseChart series={expenseAnalytics.data.series} />
          </div>

          <div className="rounded-lg border border-soft-sage bg-white shadow-sm p-4">
            <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-neutral-500">Expense by Category</h2>
            {expenseAnalytics.data.byCategory.length === 0 ? (
              <p className="text-sm text-neutral-500">No expenses recorded for this period.</p>
            ) : (
              expenseAnalytics.data.byCategory.map((row) => (
                <BreakdownRow key={row.categoryName} label={row.categoryName} amount={row.amount} percentage={row.percentage} />
              ))
            )}
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="rounded-lg border border-soft-sage bg-white shadow-sm p-4">
          <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-neutral-500">Recent Expenses</h2>
          {recentExpenses.data && recentExpenses.data.length > 0 ? (
            <ul className="divide-y divide-soft-sage/60 text-sm">
              {recentExpenses.data.slice(0, 6).map((expense) => (
                <li key={expense.id} className="flex items-center justify-between py-1.5">
                  <div>
                    <div className={expense.voidedAt ? "text-neutral-400 line-through" : "text-neutral-700"}>
                      {expense.categoryName} — {expense.description}
                    </div>
                    <div className="text-xs text-neutral-400">
                      {new Date(expense.createdAt).toLocaleString()} · {expense.recordedByName}
                    </div>
                  </div>
                  <span className={expense.voidedAt ? "text-neutral-400 line-through" : "text-neutral-800"}>
                    {formatMoney(expense.amount)}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-neutral-500">No expenses recorded yet.</p>
          )}
        </div>

        <div className="rounded-lg border border-soft-sage bg-white shadow-sm p-4">
          <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-neutral-500">Recent Cash Withdrawals</h2>
          {recentWithdrawals.data && recentWithdrawals.data.length > 0 ? (
            <ul className="divide-y divide-soft-sage/60 text-sm">
              {recentWithdrawals.data.slice(0, 6).map((withdrawal) => (
                <li key={withdrawal.id} className="flex items-center justify-between py-1.5">
                  <div>
                    <div className={withdrawal.voidedAt ? "text-neutral-400 line-through" : "text-neutral-700"}>
                      {withdrawal.reason}
                    </div>
                    <div className="text-xs text-neutral-400">
                      {new Date(withdrawal.createdAt).toLocaleString()} · {withdrawal.recordedByName}
                    </div>
                  </div>
                  <span className={withdrawal.voidedAt ? "text-neutral-400 line-through" : "text-neutral-800"}>
                    {formatMoney(withdrawal.amount)}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-neutral-500">No cash withdrawals recorded yet.</p>
          )}
        </div>
      </div>
    </PageContainer>
  );
}
