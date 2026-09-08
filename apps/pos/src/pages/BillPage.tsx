import { useEffect, useRef, useState } from "react";
import { Navigate, useNavigate, useParams } from "react-router-dom";
import {
  DISCOUNT_TYPES,
  formatMoney,
  hasPermission,
  moneyToDisplayNumber,
  type DiscountType,
  type PaymentMethodCode,
} from "@bit-bladi/types";
import { Button, StatusBadge } from "@bit-bladi/ui";
import { PageContainer } from "../components/PageContainer";
import { usePageHeader } from "../lib/PageHeaderContext";
import { useAuth } from "../lib/AuthContext";
import { ApiError } from "../lib/apiClient";
import { fetchReceiptPdf } from "../lib/receiptPdf";
import { usePdfPreview } from "../lib/usePdfPreview";
import { PdfPreviewOverlay } from "../components/PdfPreviewOverlay";
import { useBillQuery, useOpenBillMutation, useRecordPaymentMutation, useVoidPaymentMutation } from "../lib/queries";
import { useApplyDiscountMutation } from "../lib/managerQueries";

const METHOD_LABELS: Record<PaymentMethodCode, string> = {
  CASH: "Cash",
  MPESA: "M-Pesa",
  CARD: "Card",
};

interface PaymentOption {
  key: string;
  methodCode: PaymentMethodCode;
  channel: string | null;
  label: string;
}

// The five buttons the cashier actually taps. M-Pesa's three channels all
// settle as the same methodCode (MPESA) for business-day reporting — the
// channel is stored separately, purely for the receipt and reconciliation.
const PAYMENT_OPTIONS: PaymentOption[] = [
  { key: "CASH", methodCode: "CASH", channel: null, label: "Cash" },
  { key: "MPESA_PAYBILL", methodCode: "MPESA", channel: "M-Pesa Paybill", label: "M-Pesa Paybill" },
  { key: "MPESA_SEND", methodCode: "MPESA", channel: "M-Pesa Send Money", label: "Send Money" },
  { key: "MPESA_POCHI", methodCode: "MPESA", channel: "M-Pesa Pochi la Biashara", label: "Pochi" },
  { key: "CARD", methodCode: "CARD", channel: null, label: "Card" },
];

const NON_DISCOUNTABLE_STATUSES = new Set(["PAID", "CANCELLED", "VOIDED"]);

function DiscountControl({ orderId }: { orderId: string }) {
  const applyDiscount = useApplyDiscountMutation();
  const [open, setOpen] = useState(false);
  const [type, setType] = useState<DiscountType>("PERCENTAGE");
  const [value, setValue] = useState("");
  const [reason, setReason] = useState("");

  if (!open) {
    return (
      <button className="text-xs text-sage-green underline" onClick={() => setOpen(true)}>
        Apply discount
      </button>
    );
  }

  return (
    <div className="mt-1 rounded-md bg-soft-sage/30 p-2 text-xs">
      <div className="mb-1 flex gap-1">
        {DISCOUNT_TYPES.map((t) => (
          <button
            key={t}
            onClick={() => setType(t)}
            className={`rounded px-2 py-1 ${type === t ? "bg-sage-green text-white" : "bg-white"}`}
          >
            {t === "PERCENTAGE" ? "%" : "Fixed"}
          </button>
        ))}
        <input
          type="number"
          placeholder="Value"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          className="w-20 rounded border border-soft-sage px-1"
        />
      </div>
      <input
        placeholder="Reason"
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        className="mb-1 w-full rounded border border-soft-sage px-1 py-0.5"
      />
      <div className="flex gap-2">
        <button
          className="text-sage-green underline"
          disabled={!value || !reason.trim() || applyDiscount.isPending}
          onClick={() =>
            applyDiscount.mutate(
              { orderId, input: { type, value: Number(value), reason: reason.trim() } },
              { onSuccess: () => setOpen(false) }
            )
          }
        >
          Apply
        </button>
        <button className="text-neutral-500 underline" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
      {applyDiscount.isError && (
        <p className="mt-1 text-red-700">
          {applyDiscount.error instanceof ApiError ? applyDiscount.error.message : "Couldn't apply discount."}
        </p>
      )}
    </div>
  );
}

/**
 * Manager/Owner only — reverses a mistakenly-recorded payment (wrong
 * amount/method, duplicate). Same expand-in-place reason-prompt pattern as
 * discount/cancellation controls elsewhere in this app. If this was the
 * payment that had fully settled the bill, the mutation's response updates
 * the cached bill to `status: "OPEN"` again, which naturally flips this
 * page back to the payment-collection view — no extra plumbing needed here.
 */
function VoidPaymentControl({ paymentId }: { paymentId: string }) {
  const voidPayment = useVoidPaymentMutation();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");

  if (!open) {
    return (
      <button className="text-red-600 underline" onClick={() => setOpen(true)}>
        Void
      </button>
    );
  }

  return (
    <div className="flex items-center gap-2">
      <input
        autoFocus
        placeholder="Reason (required)"
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        className="min-h-8 w-40 rounded border border-soft-sage px-2 text-xs"
        disabled={voidPayment.isPending}
      />
      <button
        className="font-medium text-red-600 underline disabled:text-neutral-300"
        disabled={reason.trim().length < 3 || voidPayment.isPending}
        onClick={() =>
          voidPayment.mutate(
            { paymentId, input: { reason: reason.trim() } },
            { onSuccess: () => setOpen(false) }
          )
        }
      >
        {voidPayment.isPending ? "Voiding..." : "Confirm"}
      </button>
      <button className="text-neutral-500 underline" onClick={() => setOpen(false)} disabled={voidPayment.isPending}>
        Cancel
      </button>
      {voidPayment.isError && (
        <p className="text-red-700" role="alert">
          {voidPayment.error instanceof ApiError ? voidPayment.error.message : "Couldn't void this payment."}
        </p>
      )}
    </div>
  );
}

export function BillPage() {
  const { id: tableId } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { accessToken, user } = useAuth();
  const canApplyDiscounts = user?.role === "MANAGER" || user?.role === "OWNER";
  // Defense in depth against a waiter reaching this screen by navigating to
  // /bills/:id directly (the "Settle Bill" link itself is already hidden
  // from them in TableOrderPage) — matches ROLE_PERMISSIONS.SETTLE_PAYMENT,
  // which the server enforces regardless of what this page does anyway.
  const canSettle = hasPermission(user?.role, "SETTLE_PAYMENT");
  const canVoidPayment = hasPermission(user?.role, "VOID_PAYMENT");

  const openBill = useOpenBillMutation();
  const [billId, setBillId] = useState<string | null>(null);
  const bill = useBillQuery(billId);
  const recordPayment = useRecordPaymentMutation();
  const pdfPreview = usePdfPreview();

  const [selectedOptionKey, setSelectedOptionKey] = useState<string>("CASH");
  const selectedOption = PAYMENT_OPTIONS.find((o) => o.key === selectedOptionKey)!;
  const isMpesa = selectedOption.methodCode === "MPESA";
  const [amount, setAmount] = useState("");
  const [reference, setReference] = useState("");
  const [lastResult, setLastResult] = useState<{ change: string; receiptId: string } | null>(null);
  // Tracks the balance the "Amount paid" field was last auto-filled with,
  // so we can tell "user hasn't touched it" apart from "user typed a
  // custom amount" when the balance changes underneath them (e.g. a
  // manager applies a discount after the field was already pre-filled).
  const lastSyncedBalance = useRef<string | null>(null);

  // Guard against React StrictMode double-invoking this effect in dev: the
  // server now tolerates two concurrent "open bill" calls safely (see
  // billService), but there's no reason to fire the redundant request.
  const hasOpenedBill = useRef(false);
  useEffect(() => {
    if (!tableId || hasOpenedBill.current || !canSettle) return;
    hasOpenedBill.current = true;
    openBill.mutate(tableId, { onSuccess: (data) => setBillId(data.bill.id) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tableId, canSettle]);

  useEffect(() => {
    if (!bill.data) return;
    if (amount === "" || amount === lastSyncedBalance.current) {
      setAmount(bill.data.balance);
      lastSyncedBalance.current = bill.data.balance;
    }
    // Only re-sync when the balance itself changes — not on every render/typed keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bill.data?.balance]);

  async function handleSettle() {
    if (!billId) return;
    setLastResult(null);
    try {
      const result = await recordPayment.mutateAsync({
        billId,
        methodCode: selectedOption.methodCode,
        channel: selectedOption.channel ?? undefined,
        reference: isMpesa ? reference.trim() : undefined,
        amount: Number(amount),
        idempotencyKey: crypto.randomUUID(),
      });
      setLastResult({ change: result.change, receiptId: result.receipt.id });
      setAmount(result.bill.balance);
      lastSyncedBalance.current = result.bill.balance;
      setReference("");
    } catch {
      // surfaced via recordPayment.error below
    }
  }

  usePageHeader(
    bill.data ? (
      <>
        <span className="text-neutral-400">/</span>
        <span className="font-medium text-neutral-700">Table {bill.data.tableNumber}</span>
        <StatusBadge status={bill.data.status} />
      </>
    ) : null
  );

  if (!canSettle) {
    return <Navigate to={tableId ? `/tables/${tableId}` : "/"} replace />;
  }

  if (openBill.isPending || bill.isLoading) {
    return <p className="p-6 text-neutral-500">Loading bill...</p>;
  }

  if (openBill.isError || bill.isError || !bill.data) {
    const err = openBill.error ?? bill.error;
    return (
      <p className="p-6 text-red-700" role="alert">
        {err instanceof ApiError ? err.message : "Couldn't load this bill."}{" "}
        <button className="underline" onClick={() => navigate("/")}>
          Back to tables
        </button>
      </p>
    );
  }

  const billData = bill.data;
  const isSettled = billData.status === "PAID";
  const isVoided = billData.status === "VOIDED";
  const billNotYetPrinted = !billData.billPrintedAt;

  return (
    <PageContainer>
      <div className="mx-auto max-w-2xl">
        <button className="mb-4 text-sm text-sage-green underline" onClick={() => navigate("/")}>
          ← Back to tables
        </button>

        <div className="mb-6 rounded-lg border border-soft-sage bg-white shadow-sm p-4">
          <h2 className="mb-3 text-center text-sm font-semibold uppercase tracking-wide text-neutral-500">
            Settle Bill
          </h2>
          <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
            <span className="text-neutral-500">Bill #</span>
            <span className="text-right font-medium text-neutral-800">{billData.billNumber}</span>
            <span className="text-neutral-500">Table</span>
            <span className="text-right font-medium text-neutral-800">{billData.tableNumber}</span>
            {billData.waiterName && (
              <>
                <span className="text-neutral-500">Waiter</span>
                <span className="text-right font-medium text-neutral-800">{billData.waiterName}</span>
              </>
            )}
          </div>
          <div className="mt-3 flex items-center justify-between border-t border-soft-sage pt-3">
            <span className="text-sm font-semibold uppercase tracking-wide text-neutral-500">Total</span>
            <span className="text-xl font-semibold text-burgundy">{formatMoney(billData.total)}</span>
          </div>
        </div>

        <div className="mb-6 rounded-lg border border-soft-sage bg-white shadow-sm p-4">
          <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-neutral-500">
            Orders on this bill
          </h2>
          {billData.orders.map((order) => (
            <div key={order.id} className="mb-3 border-b border-soft-sage/60 pb-2 last:border-0 last:pb-0">
              <div className="mb-1 flex items-center justify-between text-sm text-neutral-500">
                <span>
                  Order #{order.orderNumber} · {order.waiterName}
                </span>
                <StatusBadge status={order.status} />
              </div>
              <ul className="text-sm">
                {order.items.map((item) => (
                  <li key={item.id} className="flex justify-between">
                    <span>
                      {item.quantity} × {item.name}
                    </span>
                    <span>{formatMoney(moneyToDisplayNumber(item.price) * item.quantity)}</span>
                  </li>
                ))}
              </ul>
              {Number(order.discountTotal) > 0 && (
                <p className="mt-1 text-xs text-burgundy">
                  Discount applied: -{formatMoney(order.discountTotal)}
                </p>
              )}
              {canApplyDiscounts && !isSettled && !NON_DISCOUNTABLE_STATUSES.has(order.status) && (
                <div className="mt-1">
                  <DiscountControl orderId={order.id} />
                </div>
              )}
            </div>
          ))}

          <div className="flex items-center justify-between border-t border-soft-sage pt-2 text-lg font-semibold">
            <span>Total</span>
            <span className="text-burgundy">{formatMoney(billData.total)}</span>
          </div>
          {Number(billData.amountPaid) > 0 && (
            <div className="mt-1 flex items-center justify-between text-sm text-neutral-500">
              <span>Paid so far</span>
              <span>{formatMoney(billData.amountPaid)}</span>
            </div>
          )}
          <div className="mt-1 flex items-center justify-between text-sm font-medium text-neutral-700">
            <span>Balance</span>
            <span>{formatMoney(billData.balance)}</span>
          </div>
        </div>

        {lastResult && Number(lastResult.change) > 0 && (
          <p className="mb-4 rounded-lg bg-emerald-50 p-3 text-sm font-medium text-emerald-800">
            Change due: {formatMoney(lastResult.change)}
          </p>
        )}

        {isVoided ? (
          <div className="rounded-lg border border-soft-sage bg-neutral-50 p-4 text-neutral-700">
            <p className="font-medium">This bill was voided.</p>
            <p className="mt-1 text-sm">All orders on it were cancelled — there is nothing to pay.</p>
          </div>
        ) : isSettled ? (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-emerald-800">
            <p className="mb-3 font-medium">Bill settled. The table is now available.</p>
            {billData.payments.map(
              (payment) =>
                payment.receipt && (
                  <div key={payment.id} className="mb-2 text-sm">
                    <div className="flex items-center justify-between">
                      <span className={payment.voidedAt ? "text-neutral-400 line-through" : undefined}>
                        Receipt #{payment.receipt.receiptNumber} — {payment.channel ?? METHOD_LABELS[payment.methodCode]}{" "}
                        ({formatMoney(payment.amount)})
                        {payment.reference && ` · Ref: ${payment.reference}`}
                      </span>
                      <div className="flex items-center gap-3">
                        <button
                          className="underline"
                          onClick={async () => {
                            if (!accessToken) return;
                            const url = await fetchReceiptPdf(payment.receipt!.id, accessToken);
                            pdfPreview.open(url, "Receipt");
                          }}
                        >
                          Print
                        </button>
                        {canVoidPayment && !payment.voidedAt && <VoidPaymentControl paymentId={payment.id} />}
                      </div>
                    </div>
                    {payment.voidedAt && (
                      <p className="text-xs text-neutral-500">
                        Voided by {payment.voidedByName} — {payment.voidReason}
                      </p>
                    )}
                  </div>
                )
            )}
          </div>
        ) : billNotYetPrinted ? (
          <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-amber-800" role="alert">
            <p className="font-medium">Bill not printed yet</p>
            <p className="mt-1 text-sm">
              The waiter needs to print this table's bill for the customer before payment can be settled.
            </p>
          </div>
        ) : (
          <div className="rounded-lg border border-soft-sage bg-white shadow-sm p-4">
            <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-neutral-500">
              Take payment
            </h2>

            {recordPayment.isError && (
              <p className="mb-3 rounded-md bg-red-50 p-3 text-sm text-red-700" role="alert">
                {recordPayment.error instanceof ApiError
                  ? recordPayment.error.message
                  : "Payment failed. Please try again."}
              </p>
            )}

            <label className="mb-1 block text-sm font-medium">Payment Method</label>
            <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
              {PAYMENT_OPTIONS.map((option) => (
                <button
                  key={option.key}
                  onClick={() => setSelectedOptionKey(option.key)}
                  className={`min-h-11 rounded-lg border px-3 py-2 text-sm font-medium ${
                    selectedOptionKey === option.key
                      ? "border-sage-green bg-sage-green text-white"
                      : "border-soft-sage bg-white text-neutral-700"
                  }`}
                >
                  {option.label}
                </button>
              ))}
            </div>

            {isMpesa && (
              <>
                <label htmlFor="reference" className="mb-1 block text-sm font-medium">
                  M-Pesa Reference
                </label>
                <input
                  id="reference"
                  type="text"
                  placeholder="e.g. QABC123XYZ"
                  value={reference}
                  onChange={(e) => setReference(e.target.value.toUpperCase())}
                  className="mb-3 min-h-11 w-full rounded-lg border border-soft-sage px-3 py-2 uppercase focus:outline-none focus:ring-2 focus:ring-sage-green"
                />
              </>
            )}

            <label htmlFor="amount" className="mb-1 block text-sm font-medium">
              Amount paid
            </label>
            <input
              id="amount"
              type="number"
              min="0"
              step="1"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className="mb-3 min-h-11 w-full rounded-lg border border-soft-sage px-3 py-2 focus:outline-none focus:ring-2 focus:ring-sage-green"
            />

            <Button
              variant="primary"
              className="w-full"
              onClick={handleSettle}
              disabled={
                recordPayment.isPending ||
                !amount ||
                Number(amount) <= 0 ||
                (isMpesa && !reference.trim())
              }
            >
              {recordPayment.isPending ? "Processing..." : "Confirm Payment"}
            </Button>
          </div>
        )}
      </div>
      {pdfPreview.preview && (
        <PdfPreviewOverlay url={pdfPreview.preview.url} title={pdfPreview.preview.title} onBack={pdfPreview.close} />
      )}
    </PageContainer>
  );
}
