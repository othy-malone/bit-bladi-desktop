import { useState } from "react";
import { Button, StatusBadge } from "@bit-bladi/ui";
import { formatMoney } from "@bit-bladi/types";
import type { MethodReconciliationRow, ShiftDto } from "@bit-bladi/types";
import { PageContainer } from "../../components/PageContainer";
import { ReconciliationTable } from "../../components/ReconciliationTable";
import { usePageHeader } from "../../lib/PageHeaderContext";
import { useAuth } from "../../lib/AuthContext";
import { ApiError } from "../../lib/apiClient";
import { fetchShiftReportPdf } from "../../lib/receiptPdf";
import { usePdfPreview } from "../../lib/usePdfPreview";
import { PdfPreviewOverlay } from "../../components/PdfPreviewOverlay";
import { useConfirmPaymentMutation, useShiftBalanceQuery, type ShiftCounts } from "../../lib/queries";
import { useOverrideCloseShiftMutation, useShiftsQuery } from "../../lib/managerQueries";

/**
 * Manager/owner oversight of every cashier's shift (§ cashier balancing).
 * A shift a cashier can't balance themselves is force-closed here — always
 * with a reason, always audited (shiftService.overrideClose), never silent.
 */
export function ShiftsPage() {
  usePageHeader(<h1 className="text-base font-semibold text-neutral-800">Cashier Shifts</h1>);
  const { accessToken } = useAuth();
  const [filter, setFilter] = useState<"OPEN" | "CLOSED" | undefined>(undefined);
  const shifts = useShiftsQuery(filter);

  return (
    <PageContainer>
      <div className="mb-4 flex gap-2">
        {(["ALL", "OPEN", "CLOSED"] as const).map((option) => (
          <button
            key={option}
            onClick={() => setFilter(option === "ALL" ? undefined : option)}
            className={`rounded-full px-3 py-1 text-sm ${
              (filter ?? "ALL") === option
                ? "bg-sage-green text-white"
                : "bg-white text-neutral-600 border border-soft-sage"
            }`}
          >
            {option}
          </button>
        ))}
      </div>

      {shifts.isLoading && <p className="text-neutral-500">Loading shifts...</p>}
      {shifts.data?.length === 0 && <p className="text-neutral-500">No shifts yet.</p>}

      <div className="space-y-3">
        {shifts.data?.map((shift) => (
          <ShiftRow key={shift.id} shift={shift} accessToken={accessToken} />
        ))}
      </div>
    </PageContainer>
  );
}

function ShiftRow({ shift, accessToken }: { shift: ShiftDto; accessToken: string | null }) {
  const [showOverride, setShowOverride] = useState(false);
  const pdfPreview = usePdfPreview();

  return (
    <div className="rounded-lg border border-soft-sage bg-white shadow-sm p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="font-medium text-neutral-800">
            Shift #{shift.shiftNumber} · {shift.cashierName}
          </p>
          <p className="text-xs text-neutral-500">
            Opened {new Date(shift.openedAt).toLocaleString()}
            {shift.closedAt ? ` · Closed ${new Date(shift.closedAt).toLocaleString()}` : ""}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {shift.isOverride && <StatusBadge status="Override" tone="warning" />}
          <StatusBadge status={shift.status} tone={shift.status === "OPEN" ? "neutral" : "success"} />
        </div>
      </div>

      {shift.status === "CLOSED" && (
        <div className="mt-2 text-sm text-neutral-600">
          <p>Cash Difference: {formatMoney(shift.cashDifference ?? "0")}</p>
          {shift.isOverride && (
            <p className="text-amber-700">
              Overridden by {shift.overrideByName ?? "-"}: {shift.overrideReason}
            </p>
          )}
          <Button
            variant="secondary"
            className="mt-2"
            onClick={async () => {
              if (!accessToken) return;
              const url = await fetchShiftReportPdf(shift.id, accessToken);
              pdfPreview.open(url, "Shift Report");
            }}
          >
            View Report PDF
          </Button>
        </div>
      )}

      {shift.status === "OPEN" && (
        <div className="mt-2">
          <button className="text-sm text-sage-green underline" onClick={() => setShowOverride((v) => !v)}>
            {showOverride ? "Hide" : "Review / Override Close"}
          </button>
          {showOverride && <OverrideCloseForm shift={shift} onDone={() => setShowOverride(false)} />}
        </div>
      )}
      {pdfPreview.preview && (
        <PdfPreviewOverlay url={pdfPreview.preview.url} title={pdfPreview.preview.title} onBack={pdfPreview.close} />
      )}
    </div>
  );
}

const COUNT_FIELD_BY_RAIL: Record<string, keyof ShiftCounts> = {
  CASH: "cashCounted",
  MPESA_PAYBILL: "mpesaPaybillCounted",
  MPESA_SEND_MONEY: "mpesaSendMoneyCounted",
  MPESA_POCHI: "mpesaPochiCounted",
  CARD: "cardCounted",
};

function OverrideCloseForm({ shift, onDone }: { shift: ShiftDto; onDone: () => void }) {
  const { user } = useAuth();
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const counts: ShiftCounts = {};
  for (const [field, raw] of Object.entries(inputs)) {
    const parsed = Number(raw);
    if (raw.trim() && Number.isFinite(parsed) && parsed >= 0) counts[field as keyof ShiftCounts] = parsed;
  }
  const balance = useShiftBalanceQuery(shift.id, counts);
  const override = useOverrideCloseShiftMutation();
  const confirm = useConfirmPaymentMutation();
  const [reason, setReason] = useState("");
  const data = balance.data;

  function handleSubmit() {
    if (reason.trim().length < 3) return;
    override.mutate({ shiftId: shift.id, input: { ...counts, reason: reason.trim() } }, { onSuccess: onDone });
  }

  function renderActual(row: MethodReconciliationRow) {
    const field = COUNT_FIELD_BY_RAIL[row.key]!;
    return (
      <input
        type="number"
        inputMode="decimal"
        min="0"
        placeholder={row.actual ?? "—"}
        value={inputs[field] ?? ""}
        onChange={(e) => setInputs((prev) => ({ ...prev, [field]: e.target.value }))}
        className="min-h-9 w-28 rounded-md border border-soft-sage px-2 py-1 text-right"
      />
    );
  }

  const willRaise =
    (data?.reconciliation.filter((r) => r.actual !== null && !r.isBalanced).length ?? 0) + (data?.pendingBills.length ?? 0);

  return (
    <div className="mt-3 space-y-3 rounded-lg bg-neutral-50 p-3">
      {data && (
        <ReconciliationTable
          rows={data.reconciliation}
          renderActual={renderActual}
          canConfirm={(row) => row.cashierId !== user?.id}
          onConfirm={(paymentId) => confirm.mutate(paymentId)}
          confirmingId={confirm.isPending ? (confirm.variables ?? null) : null}
        />
      )}
      {confirm.isError && (
        <p className="text-xs text-red-700" role="alert">
          {confirm.error instanceof ApiError ? confirm.error.message : "Couldn't confirm that payment."}
        </p>
      )}
      {data && !data.canCloseOrPrint && (
        <ul className="list-disc pl-4 text-xs text-red-700">
          {data.blockReasons.map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
      )}
      {data && willRaise > 0 && (
        <p className="text-xs text-amber-800">
          Forcing this close will record {willRaise} discrepancy(ies) — every rail that doesn't balance and every
          bill still owing. Nothing is hidden or written off.
        </p>
      )}
      <textarea
        placeholder="Reason for override (required)"
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        className="min-h-20 w-full rounded-lg border border-soft-sage px-3 py-2 text-sm"
      />
      {override.isError && (
        <p className="text-sm text-red-700" role="alert">
          {override.error instanceof ApiError ? override.error.message : "Couldn't override-close the shift."}
        </p>
      )}
      <Button
        variant="danger"
        onClick={handleSubmit}
        disabled={override.isPending || reason.trim().length < 3}
      >
        {override.isPending ? "Closing..." : "Force Close Shift"}
      </Button>
    </div>
  );
}
