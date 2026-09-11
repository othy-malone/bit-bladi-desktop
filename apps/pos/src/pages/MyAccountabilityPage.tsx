import { formatMoney } from "@bit-bladi/types";
import { PageContainer } from "../components/PageContainer";
import { DiscrepancyCard } from "../components/DiscrepancyCard";
import { PendingPrintedBillsList } from "../components/PendingBillsList";
import { usePageHeader } from "../lib/PageHeaderContext";
import { useAuth } from "../lib/AuthContext";
import { useMyDiscrepanciesQuery, useMyPendingPrintedBillsQuery } from "../lib/queries";

/**
 * A waiter's or cashier's own record: every shortage or discrepancy
 * recorded against them (with the reason and who decided), and — for a
 * waiter — every bill they printed that the customer hasn't paid yet.
 * Read-only: only a manager can assign or resolve.
 */
export function MyAccountabilityPage() {
  usePageHeader(<h1 className="text-base font-semibold text-neutral-800">My Accountability</h1>);
  const { user } = useAuth();
  const isWaiter = user?.role === "WAITER";
  const discrepancies = useMyDiscrepanciesQuery();
  const pendingPrinted = useMyPendingPrintedBillsQuery(isWaiter);

  const open = discrepancies.data?.filter((d) => d.status === "OPEN") ?? [];
  const resolved = discrepancies.data?.filter((d) => d.status === "RESOLVED") ?? [];
  const openShort = open
    .filter((d) => Number(d.difference) < 0 && d.accountability !== "UNASSIGNED")
    .reduce((sum, d) => sum + Math.abs(Number(d.difference)), 0);

  return (
    <PageContainer>
      <div className="mx-auto max-w-3xl space-y-4">
        <div className="rounded-lg border border-soft-sage bg-white shadow-sm p-4">
          <p className="text-sm text-neutral-600">
            {open.length === 0
              ? "Nothing is recorded against you right now."
              : `${open.length} open item(s) on your record${openShort > 0 ? ` — ${formatMoney(openShort)} short` : ""}.`}
          </p>
          <p className="mt-1 text-xs text-neutral-500">
            Only a manager can assign or resolve these. Each one shows why it is on your record.
          </p>
        </div>

        {isWaiter && (
          <div className="rounded-lg border border-soft-sage bg-white shadow-sm p-4">
            <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-amber-800">
              My printed bills not yet paid ({pendingPrinted.data?.length ?? 0})
            </h2>
            <PendingPrintedBillsList
              rows={pendingPrinted.data ?? []}
              canOpen={false}
              emptyText="Every bill you printed has been paid."
            />
          </div>
        )}

        {discrepancies.isLoading && <p className="text-neutral-500">Loading...</p>}
        {discrepancies.isError && (
          <p className="rounded-lg bg-red-50 p-3 text-sm text-red-700" role="alert">
            Couldn't load your record.
          </p>
        )}

        {open.length > 0 && (
          <section className="space-y-3">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-red-700">Open</h2>
            {open.map((d) => (
              <DiscrepancyCard key={d.id} d={d} />
            ))}
          </section>
        )}
        {resolved.length > 0 && (
          <section className="space-y-3">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-neutral-500">Resolved</h2>
            {resolved.map((d) => (
              <DiscrepancyCard key={d.id} d={d} />
            ))}
          </section>
        )}
      </div>
    </PageContainer>
  );
}
