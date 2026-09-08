import { useState } from "react";
import { Navigate } from "react-router-dom";
import { Button } from "@bit-bladi/ui";
import { formatMoney } from "@bit-bladi/types";
import { PageContainer } from "../components/PageContainer";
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
  usePrintShiftReportMutation,
  useShiftBalanceQuery,
  useShiftReportQuery,
} from "../lib/queries";

/**
 * §CRITICAL — cashier balancing before shift report: a cashier opens a
 * shift with a float, and can only close it (and only print the final
 * report) once cash is balanced and no bills are still pending — the
 * backend re-checks all of this itself on close/report (shiftService.ts),
 * this screen is just the UX around that gate.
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
      <div className="mx-auto max-w-xl">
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

function OpenShiftPanel({ shift }: { shift: { id: string; shiftNumber: number; openingCash: string; openedAt: string } }) {
  const [cashCounted, setCashCounted] = useState("");
  const [showPending, setShowPending] = useState(false);
  const countedNumber = cashCounted.trim() ? Number(cashCounted) : undefined;
  const balance = useShiftBalanceQuery(shift.id, countedNumber);
  const closeShift = useCloseShiftMutation();

  function handleClose() {
    const parsed = Number(cashCounted);
    if (!Number.isFinite(parsed) || parsed < 0) return;
    closeShift.mutate({ shiftId: shift.id, input: { cashCounted: parsed } });
  }

  const data = balance.data;
  const canClose = Boolean(data?.canCloseOrPrint) && cashCounted.trim() !== "";

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-soft-sage bg-white shadow-sm p-4">
        <p className="text-sm text-neutral-500">Shift #{shift.shiftNumber}</p>
        <p className="text-sm text-neutral-500">Opened: {new Date(shift.openedAt).toLocaleString()}</p>
        <p className="text-sm text-neutral-500">Opening cash: {formatMoney(shift.openingCash)}</p>
      </div>

      <div className="rounded-lg border border-soft-sage bg-white shadow-sm p-4">
        <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-neutral-500">Count Cash</h2>
        <input
          type="number"
          inputMode="decimal"
          placeholder="Cash counted (KES)"
          value={cashCounted}
          onChange={(e) => setCashCounted(e.target.value)}
          className="min-h-11 w-full rounded-lg border border-soft-sage px-3 py-2 focus:outline-none focus:ring-2 focus:ring-sage-green"
        />

        {data && (
          <div className="mt-3 space-y-1 text-sm">
            <p>Expected Cash: {formatMoney(data.expectedCash)}</p>
            {data.cashCounted !== null && (
              <>
                <p>Cash Counted: {formatMoney(data.cashCounted)}</p>
                <p className={data.isCashBalanced ? "text-emerald-700" : "text-red-600"}>
                  Difference: {formatMoney(data.cashDifference ?? "0")}
                </p>
              </>
            )}
          </div>
        )}

        {data && data.pendingBills.length > 0 && (
          <div className="mt-3">
            <button
              className="text-sm text-sage-green underline"
              onClick={() => setShowPending((v) => !v)}
            >
              {showPending ? "Hide" : "View"} Pending Bills ({data.pendingBills.length})
            </button>
            {showPending && (
              <ul className="mt-2 space-y-2">
                {data.pendingBills.map((bill) => (
                  <li key={bill.billId} className="rounded-lg bg-neutral-50 p-2 text-xs text-neutral-700">
                    <p className="font-medium">
                      Bill #{bill.billNumber} · Order {bill.orderNumbers.map((n) => `#${n}`).join(", ")}
                    </p>
                    <p>
                      Table {bill.tableNumber} · Waiter: {bill.waiterName ?? "-"}
                    </p>
                    <p>Total: {formatMoney(bill.total)}</p>
                    <p>Bill: {bill.billPrintedAt ? "PRINTED" : "not printed"}</p>
                    <p>Payment: {bill.paymentStatus === "NOT_CONFIRMED" ? "NOT CONFIRMED" : "PARTIALLY PAID"}</p>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {data && !data.canCloseOrPrint && (
          <div className="mt-3 rounded-lg bg-red-50 p-3 text-sm text-red-700" role="alert">
            <p className="font-semibold">SHIFT CANNOT BE CLOSED</p>
            <ul className="mt-1 list-disc pl-4">
              {data.blockReasons.map((reason) => (
                <li key={reason}>{reason}</li>
              ))}
            </ul>
          </div>
        )}

        {data && data.canCloseOrPrint && (
          <p className="mt-3 text-sm font-semibold text-emerald-700">SHIFT BALANCED</p>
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

  return (
    <div className="rounded-lg border border-soft-sage bg-white shadow-sm p-4">
      <p className="mb-2 text-sm font-semibold text-emerald-700">
        {data?.status === "OVERRIDDEN" ? "SHIFT CLOSED WITH MANAGER OVERRIDE" : "SHIFT BALANCED"}
      </p>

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
          <p className="font-semibold">Total Sales: {formatMoney(data.totalSales)}</p>
          <p>Cash Difference: {formatMoney(data.shift.cashDifference ?? "0")}</p>
          <p>Paid Orders: {data.paidOrders}</p>
          <p>Cancelled Orders: {data.cancelledOrders}</p>
          <p>Discounts: {formatMoney(data.discountsTotal)}</p>
          <p>Pending Bills: {data.pendingBillsCount}</p>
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
