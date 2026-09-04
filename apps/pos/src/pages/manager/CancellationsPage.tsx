import { formatMoney } from "@bit-bladi/types";
import { StatusBadge } from "@bit-bladi/ui";
import { ManagerLayout } from "../../components/ManagerLayout";
import { useAllCancellationsQuery } from "../../lib/managerQueries";

/**
 * Cancellation is manager-side only and cancels the order instantly (§
 * product decision 2026-09-03) — there's no separate approve/reject step
 * left for a manager to act on, so this page is a history log rather than
 * a queue.
 */
export function CancellationsPage() {
  const cancellations = useAllCancellationsQuery();

  return (
    <ManagerLayout>
      <h1 className="mb-4 text-lg font-semibold text-neutral-800">Cancellations</h1>

      {cancellations.isLoading && <p className="text-neutral-500">Loading...</p>}
      {cancellations.isError && (
        <p className="rounded-lg bg-red-50 p-4 text-red-700" role="alert">
          Couldn't load cancellations.
        </p>
      )}
      {cancellations.data && cancellations.data.length === 0 && (
        <p className="text-neutral-500">No orders have been cancelled.</p>
      )}

      <div className="space-y-3">
        {cancellations.data?.map((request) => (
          <div key={request.id} className="rounded-lg border border-soft-sage bg-white p-4">
            <div className="mb-1 flex items-center justify-between">
              <span className="font-medium">
                Order #{request.orderNumber} · Table {request.tableNumber}
              </span>
              <div className="flex items-center gap-2">
                <span className="text-muted-gold">{formatMoney(request.orderTotal)}</span>
                <StatusBadge status={request.status} />
              </div>
            </div>
            <p className="mb-1 text-sm text-neutral-600">Cancelled by {request.requestedByName}</p>
            <p className="text-sm italic text-neutral-500">"{request.reason}"</p>
          </div>
        ))}
      </div>
    </ManagerLayout>
  );
}
