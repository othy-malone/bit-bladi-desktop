import { useState } from "react";
import type { ReactNode } from "react";
import { Navigate } from "react-router-dom";
import { Button } from "@bit-bladi/ui";
import { formatMoney } from "@bit-bladi/types";
import type { MethodReconciliationRow } from "@bit-bladi/types";
import { PageContainer } from "../components/PageContainer";
import { ReconciliationTable } from "../components/ReconciliationTable";
import { DiscrepancyCard } from "../components/DiscrepancyCard";
import { PendingPrintedBillsList, ShiftBillsList } from "../components/PendingBillsList";
import { usePageHeader } from "../lib/PageHeaderContext";
import { ApiError } from "../lib/apiClient";
import { useAuth } from "../lib/AuthContext";
import { fetchShiftReportPdf } from "../lib/receiptPdf";
import { usePdfPreview } from "../lib/usePdfPreview";
import { PdfPreviewOverlay } from "../components/PdfPreviewOverlay";
import {
  useCloseShiftMutation,
  useMyShiftQuery,
  useOpenShiftMutation,
  usePendingPrintedBillsQuery,
  usePrintShiftReportMutation,
  useShiftBalanceQuery,
  useShiftReportQuery,
  type ShiftCounts,
} from "../lib/queries";

/**
 * §CRITICAL — cashier balancing before shift report: a cashier opens a
 * shift with a float, and can only close it (and only print the final
 * report) once every payment rail is balanced, no bill is outstanding or
 * missing, and no discrepancy is unresolved — the backend re-checks all of
 * this itself on close/report (shiftService.ts), this screen is just the
 * UX around that gate.
 *
 * Running a shift is cashier-only (RUN_SHIFT) — owner/manager view and
 * override shifts from /manager/shifts instead of getting an "Open Shift"
 * prompt for themselves here.
 */
export function ShiftPage() {
  const { user, accessToken } = useAuth();
  const myShift = useMyShiftQuery(user?.role === "CASHIER");
  const shift = myShift.data ?? null;
  // GET /shifts/mine falls back to the cashier's most recently CLOSED
  // shift once there's no open one, so its report stays reachable right
  // after closing — this flag is the explicit "no, I want a new one now"
  // override, reset the instant a new shift actually opens.
  const [startingNewShift, setStartingNewShift] = useState(false);

  usePageHeader(<h1 className="text-base font-semibold text-neutral-800">My Shift</h1>);

  if (user?.role !== "CASHIER") {
    return <Navigate to="/" replace />;
  }

  const showOpenForm = !myShift.isLoading && (!shift || (shift.status === "CLOSED" && startingNewShift));

  return (
    <PageContainer>
      <div className="mx-auto max-w-3xl">
        {myShift.isLoading && <p className="text-neutral-500">Loading...</p>}

        {showOpenForm && <OpenShiftForm onOpened={() => setStartingNewShift(false)} />}
        {!showOpenForm && shift && shift.status === "OPEN" && <OpenShiftPanel shift={shift} />}
        {!showOpenForm && shift && shift.status === "CLOSED" && (
          <ClosedShiftPanel
            shiftId={shift.id}
            accessToken={accessToken}
            onStartNewShift={() => setStartingNewShift(true)}
          />
        )}
      </div>
    </PageContainer>
  );
}

function OpenShiftForm({ onOpened }: { onOpened: () => void }) {
  const openShift = useOpenShiftMutation();
  const [openingCash, setOpeningCash] = useState("");

  function handleOpen() {
    const parsed = Number(openingCash);
    if (!Number.isFinite(parsed) || parsed < 0) return;
    openShift.mutate({ openingCash: parsed }, { onSuccess: onOpened });
  }

  return (
    <div className="rounded-lg border border-soft-sage bg-white shadow-sm p-4">
      <p className="mb-3 text-sm text-neutral-600">
        No open shift yet. Enter the opening cash float to start one.
      </p>
      {openShift.isError && (
        <p className="mb-3 text-sm text-red-700" role="alert">
          {openShift.error instanceof ApiError ? openShift.error.message : "Couldn't open the shift."}
        </p>
      )}
      <div className="flex gap-2">
        <input
          type="number"
          inputMode="decimal"
          placeholder="Opening cash (KES)"
          value={openingCash}
          onChange={(e) => setOpeningCash(e.target.value)}
          className="min-h-11 flex-1 rounded-lg border border-soft-sage px-3 py-2 focus:outline-none focus:ring-2 focus:ring-sage-green"
        />
        <Button onClick={handleOpen} disabled={openShift.isPending || !openingCash.trim()}>
          {openShift.isPending ? "Opening..." : "Open Shift"}
        </Button>
      </div>
    </div>
  );
}

/** Which count field feeds which rail. Cash is required to close; the others only when that rail took money. */
const COUNT_FIELD_BY_RAIL: Record<string, keyof ShiftCounts> = {
  CASH: "cashCounted",
  MPESA_PAYBILL: "mpesaPaybillCounted",
  MPESA_SEND_MONEY: "mpesaSendMoneyCounted",
  MPESA_POCHI: "mpesaPochiCounted",
  CARD: "cardCounted",
};

function parseCounts(inputs: Record<string, string>): ShiftCounts {
  const counts: ShiftCounts = {};
  for (const [field, raw] of Object.entries(inputs)) {
    if (!raw.trim()) continue;
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= 0) counts[field as keyof ShiftCounts] = parsed;
  }
  return counts;
}

function Section({ title, count, tone, children }: { title: string; count: number; tone: "red" | "amber" | "neutral"; children: ReactNode }) {
  const toneClass = count === 0 ? "text-emerald-700" : tone === "red" ? "text-red-700" : tone === "amber" ? "text-amber-800" : "text-neutral-700";
  return (
    <div className="rounded-lg border border-soft-sage bg-white shadow-sm p-4">
      <h2 className={`mb-2 text-sm font-semibold uppercase tracking-wide ${toneClass}`}>
        {title} ({count})
      </h2>
      {children}
    </div>
  );
}

function OpenShiftPanel({ shift }: { shift: { id: string; shiftNumber: number; openingCash: string; openedAt: string } }) {
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const counts = parseCounts(inputs);
  const balance = useShiftBalanceQuery(shift.id, counts);
  const closeShift = useCloseShiftMutation();
  const pendingPrinted = usePendingPrintedBillsQuery();

  const data = balance.data;
  const cashEntered = (inputs.cashCounted ?? "").trim() !== "";
  const canClose = Boolean(data?.canCloseOrPrint) && cashEntered;
  const discrepanciesNeedingPerson = data?.openDiscrepancies.filter((d) => d.accountability !== "UNASSIGNED") ?? [];

  function handleClose() {
    if (counts.cashCounted === undefined) return;
    closeShift.mutate({ shiftId: shift.id, input: { ...counts, cashCounted: counts.cashCounted } });
  }

  function renderActual(row: MethodReconciliationRow) {
    const field = COUNT_FIELD_BY_RAIL[row.key]!;
    return (
      <input
        type="number"
        inputMode="decimal"
        min="0"
        placeholder={row.actual !== null ? row.actual : row.key === "CASH" ? "Count cash" : "Received"}
        value={inputs[field] ?? ""}
        onChange={(e) => setInputs((prev) => ({ ...prev, [field]: e.target.value }))}
        className="min-h-9 w-32 rounded-md border border-soft-sage px-2 py-1 text-right focus:outline-none focus:ring-2 focus:ring-sage-green"
      />
    );
  }

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-soft-sage bg-white shadow-sm p-4">
        <p className="text-sm text-neutral-500">Shift #{shift.shiftNumber}</p>
        <p className="text-sm text-neutral-500">Opened: {new Date(shift.openedAt).toLocaleString()}</p>
        <p className="text-sm text-neutral-500">Opening cash: {formatMoney(shift.openingCash)}</p>
      </div>

      <div className="rounded-lg border border-soft-sage bg-white shadow-sm p-4">
        <h2 className="mb-1 text-sm font-semibold uppercase tracking-wide text-neutral-500">Close Shift — Reconcile</h2>
        <p className="mb-3 text-xs text-neutral-500">
          Count the cash drawer, then enter what actually arrived on each M-Pesa channel (from the statement) and
          the card terminal. Expected is what the POS recorded — it is never changed to match.
        </p>
        {balance.isLoading && <p className="text-sm text-neutral-500">Loading...</p>}
        {data && <ReconciliationTable rows={data.reconciliation} renderActual={renderActual} />}
        {data && Number(data.refundsTotal) > 0 && (
          <p className="mt-2 text-xs text-burgundy">
            Refunds you completed this shift: {formatMoney(data.refundsTotal)} (already taken out of expected)
          </p>
        )}
      </div>

      {data && (
        <>
          <Section title="Outstanding Bills" count={data.outstandingBills.length} tone="red">
            <ShiftBillsList bills={data.outstandingBills} emptyText="No part-paid bills." />
          </Section>
          <Section title="Missing Bills" count={data.missingBills.length} tone="red">
            <ShiftBillsList bills={data.missingBills} emptyText="No bills with nothing recorded." />
          </Section>
          <Section title="Payment Discrepancies" count={discrepanciesNeedingPerson.length} tone="red">
            {discrepanciesNeedingPerson.length === 0 ? (
              <p className="text-xs text-neutral-500">None on this shift.</p>
            ) : (
              <div className="space-y-3">
                {discrepanciesNeedingPerson.map((d) => (
                  <DiscrepancyCard key={d.id} d={d} />
                ))}
              </div>
            )}
          </Section>
          <Section title="Manager Review Required" count={data.managerReviewRequired.length} tone="amber">
            {data.managerReviewRequired.length === 0 ? (
              <p className="text-xs text-neutral-500">Nothing waiting for a manager.</p>
            ) : (
              <div className="space-y-3">
                {data.managerReviewRequired.map((d) => (
                  <DiscrepancyCard key={d.id} d={d} />
                ))}
              </div>
            )}
          </Section>
        </>
      )}

      <Section title="Printed Bills Waiting For Payment" count={pendingPrinted.data?.length ?? 0} tone="amber">
        <p className="mb-2 text-xs text-neutral-500">
          Every bill a waiter has printed that the customer hasn't paid yet — across all shifts. Printing a bill
          never means it was paid.
        </p>
        <PendingPrintedBillsList rows={pendingPrinted.data ?? []} canOpen />
      </Section>

      <div className="rounded-lg border border-soft-sage bg-white shadow-sm p-4">
        {data && data.canCloseOrPrint && cashEntered ? (
          <p className="text-lg font-bold text-emerald-700">SHIFT BALANCED</p>
        ) : (
          data && (
            <div className="rounded-lg bg-red-50 p-3 text-sm text-red-700" role="alert">
              <p className="font-bold">SHIFT NOT BALANCED — CANNOT BE CLOSED</p>
              <ul className="mt-1 list-disc pl-4">
                {!cashEntered && !data.blockReasons.some((r) => r.startsWith("Cash")) && (
                  <li>Cash has not been counted yet</li>
                )}
                {data.blockReasons.map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
              <p className="mt-2 text-xs">
                Only a manager can force-close a shift that doesn't balance — and every gap is then recorded as a
                discrepancy, never hidden.
              </p>
            </div>
          )
        )}

        {closeShift.isError && (
          <p className="mt-2 text-sm text-red-700" role="alert">
            {closeShift.error instanceof ApiError ? closeShift.error.message : "Couldn't close the shift."}
          </p>
        )}

        <Button className="mt-4 w-full" onClick={handleClose} disabled={!canClose || closeShift.isPending}>
          {closeShift.isPending ? "Closing..." : "Close Shift"}
        </Button>
      </div>
    </div>
  );
}

function ClosedShiftPanel({
  shiftId,
  accessToken,
  onStartNewShift,
}: {
  shiftId: string;
  accessToken: string | null;
  onStartNewShift: () => void;
}) {
  const report = useShiftReportQuery(shiftId);
  const printReport = usePrintShiftReportMutation();
  const pdfPreview = usePdfPreview();
  const data = report.data;
  // A shift only reads BALANCED when it closed cleanly AND nothing is still open against it.
  const trulyBalanced = data?.status === "BALANCED" && data.openDiscrepanciesCount === 0;

  return (
    <div className="rounded-lg border border-soft-sage bg-white shadow-sm p-4">
      {data && (
        <p className={`mb-2 text-sm font-bold ${trulyBalanced ? "text-emerald-700" : "text-red-700"}`}>
          {trulyBalanced
            ? "SHIFT BALANCED"
            : data.status === "OVERRIDDEN"
              ? "SHIFT CLOSED WITH MANAGER OVERRIDE — NOT BALANCED"
              : "SHIFT CLOSED — DISCREPANCIES STILL OPEN"}
        </p>
      )}
      {data && data.openDiscrepanciesCount > 0 && (
        <p className="mb-2 text-xs text-red-700">
          {data.openDiscrepanciesCount} discrepancy(ies) on this shift are still waiting for a manager's decision.
        </p>
      )}

      {report.isLoading && <p className="text-neutral-500">Loading report...</p>}

      {data && (
        <div className="space-y-1 text-sm text-neutral-700">
          <p>Cashier: {data.shift.cashierName}</p>
          <p>Shift: #{data.shift.shiftNumber}</p>
          <p>Cash Sales: {formatMoney(data.cashSales)}</p>
          <p>M-Pesa Paybill: {formatMoney(data.mpesaPaybill)}</p>
          <p>M-Pesa Send Money: {formatMoney(data.mpesaSendMoney)}</p>
          <p>M-Pesa Pochi: {formatMoney(data.mpesaPochi)}</p>
          <p>Card Sales: {formatMoney(data.cardSales)}</p>
          {Number(data.onlineSales) > 0 && (
            <p>Paid Online: {formatMoney(data.onlineSales)} (not in drawer)</p>
          )}
          <p className="font-semibold">Total Sales: {formatMoney(data.totalSales)}</p>
          {Number(data.refundsTotal) > 0 && <p>Refunds paid out: {formatMoney(data.refundsTotal)}</p>}
          <p>Cash Difference: {formatMoney(data.shift.cashDifference ?? "0")}</p>
          <p>Paid Orders: {data.paidOrders}</p>
          <p>Cancelled Orders: {data.cancelledOrders}</p>
          <p>Discounts: {formatMoney(data.discountsTotal)}</p>
          <p>Pending Bills: {data.pendingBillsCount}</p>
          <div className="pt-3">
            <ReconciliationTable rows={data.reconciliation} />
          </div>
        </div>
      )}

      {printReport.isError && (
        <p className="mt-2 text-sm text-red-700" role="alert">
          {printReport.error instanceof ApiError ? printReport.error.message : "Couldn't print the report."}
        </p>
      )}

      <div className="mt-4 flex gap-2">
        <Button
          onClick={() => printReport.mutate(shiftId)}
          disabled={printReport.isPending || !data}
        >
          {printReport.isPending ? "Printing..." : "Print Final Report"}
        </Button>
        <Button
          variant="secondary"
          onClick={async () => {
            if (!accessToken) return;
            const url = await fetchShiftReportPdf(shiftId, accessToken);
            pdfPreview.open(url, "Shift Report");
          }}
          disabled={!data || !accessToken}
        >
          View PDF
        </Button>
      </div>

      <button className="mt-4 text-sm text-sage-green underline" onClick={onStartNewShift}>
        Start a new shift →
      </button>
      {pdfPreview.preview && (
        <PdfPreviewOverlay url={pdfPreview.preview.url} title={pdfPreview.preview.title} onBack={pdfPreview.close} />
      )}
    </div>
  );
}
