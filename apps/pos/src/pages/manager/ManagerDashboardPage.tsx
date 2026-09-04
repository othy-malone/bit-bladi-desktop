import { useState } from "react";
import { formatMoney } from "@bit-bladi/types";
import { Button } from "@bit-bladi/ui";
import { ManagerLayout } from "../../components/ManagerLayout";
import { useAuth } from "../../lib/AuthContext";
import { fetchBusinessDayPdf } from "../../lib/receiptPdf";
import { usePdfPreview } from "../../lib/usePdfPreview";
import { PdfPreviewOverlay } from "../../components/PdfPreviewOverlay";
import { useCloseBusinessDayMutation, useCurrentBusinessDayQuery, useOpenBusinessDayMutation } from "../../lib/managerQueries";
import { useDailySummaryQuery } from "../../lib/queries";

function StatCard({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="rounded-lg border border-soft-sage bg-white p-4">
      <div className="text-xs uppercase tracking-wide text-neutral-500">{label}</div>
      <div className="mt-1 text-2xl font-semibold text-neutral-800">{value}</div>
    </div>
  );
}

export function ManagerDashboardPage() {
  const { accessToken } = useAuth();
  const businessDay = useCurrentBusinessDayQuery();
  const summary = useDailySummaryQuery();
  const openDay = useOpenBusinessDayMutation();
  const closeDay = useCloseBusinessDayMutation();
  const [justClosedId, setJustClosedId] = useState<string | null>(null);
  const pdfPreview = usePdfPreview();

  return (
    <ManagerLayout>
      <h1 className="mb-4 text-lg font-semibold text-neutral-800">Dashboard</h1>

      <div className="mb-6 rounded-lg border border-soft-sage bg-white p-4">
        {businessDay.data ? (
          <div className="flex items-center justify-between">
            <div className="text-sm text-neutral-600">
              Business day open since {new Date(businessDay.data.openedAt).toLocaleString()}
            </div>
            <Button
              variant="secondary"
              onClick={() =>
                closeDay.mutate(undefined, { onSuccess: (data) => setJustClosedId(data.id) })
              }
              disabled={closeDay.isPending}
            >
              {closeDay.isPending ? "Closing..." : "Close Business Day"}
            </Button>
          </div>
        ) : (
          <div className="flex items-center justify-between">
            <div className="text-sm text-neutral-600">No business day is open — orders cannot be taken.</div>
            <Button variant="primary" onClick={() => openDay.mutate()} disabled={openDay.isPending}>
              {openDay.isPending ? "Opening..." : "Open Business Day"}
            </Button>
          </div>
        )}
        {justClosedId && (
          <div className="mt-3 flex items-center justify-between rounded-md bg-emerald-50 p-3 text-sm text-emerald-800">
            <span>Business day closed.</span>
            <button
              className="underline"
              onClick={async () => {
                if (!accessToken) return;
                const url = await fetchBusinessDayPdf(justClosedId, accessToken);
                pdfPreview.open(url, "Business Day Report");
              }}
            >
              Download Report PDF
            </button>
          </div>
        )}
      </div>

      {summary.isLoading && <p className="text-neutral-500">Loading today's numbers...</p>}
      {summary.isError && (
        <p className="rounded-lg bg-red-50 p-4 text-red-700" role="alert">
          Couldn't load today's summary.
        </p>
      )}

      {summary.data && (
        <>
          <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-3">
            <StatCard label="Sales Today" value={formatMoney(summary.data.totalSales)} />
            <StatCard label="Transactions" value={summary.data.totalTransactions} />
            <StatCard label="Cancelled Orders" value={summary.data.cancelledOrders} />
            <StatCard label="Pending Cancellations" value={summary.data.pendingCancellations} />
            <StatCard label="Tables Occupied" value={summary.data.tablesOccupied} />
            <StatCard label="Discounts Given" value={formatMoney(summary.data.discountsTotal)} />
          </div>

          <div className="mb-6 rounded-lg border border-soft-sage bg-white p-4">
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

          <div className="rounded-lg border border-soft-sage bg-white p-4">
            <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-neutral-500">
              Top Selling Items
            </h2>
            {summary.data.topSellingItems.length === 0 ? (
              <p className="text-sm text-neutral-500">No items sold yet today.</p>
            ) : (
              <ul className="text-sm">
                {summary.data.topSellingItems.map((item) => (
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
        </>
      )}
      {pdfPreview.preview && (
        <PdfPreviewOverlay url={pdfPreview.preview.url} title={pdfPreview.preview.title} onBack={pdfPreview.close} />
      )}
    </ManagerLayout>
  );
}
