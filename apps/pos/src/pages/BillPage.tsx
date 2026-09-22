import { useEffect, useRef, useState } from "react";
import { Navigate, useNavigate, useParams } from "react-router-dom";
import {
  DISCOUNT_TYPES,
  formatMoney,
  hasPermission,
  moneyToDisplayNumber,
  ONLINE_PAYMENT_CHANNELS,
  type DiscountType,
  type OrderType,
  type PaymentMethodCode,
} from "@bit-bladi/types";
import { Button, StatusBadge } from "@bit-bladi/ui";
import { PageContainer } from "../components/PageContainer";
import { usePageHeader } from "../lib/PageHeaderContext";
import { useAuth } from "../lib/AuthContext";
import { ApiError } from "../lib/apiClient";
import { DocumentPreviewOverlay } from "../components/DocumentPreviewOverlay";
import {
  useBillQuery,
  useCompleteRefundMutation,
  useConfirmPaymentMutation,
  useOpenBillMutation,
  usePrintReceiptMutation,
  useRecordPaymentMutation,
  useRequestRefundMutation,
  useVoidPaymentMutation,
} from "../lib/queries";
import { useApplyDiscountMutation } from "../lib/managerQueries";
import type { PaymentDto, RefundRequestDto } from "@bit-bladi/types";

const METHOD_LABELS: Record<PaymentMethodCode, string> = {
  CASH: "Cash",
  MPESA: "M-Pesa",
  CARD: "Card",
  ONLINE: "Paid Online",
};

/**
 * [ RECEIPT ] preview. Print sends it to the receipt printer through the
 * existing audited print (RECEIPT_PRINTED / RECEIPT_REPRINTED) — the same
 * receipt, same R-number, every time.
 */
function ReceiptPreview({ receiptId, onBack }: { receiptId: string; onBack: () => void }) {
  const printReceipt = usePrintReceiptMutation();
  const message = printReceipt.isError
    ? { tone: "error" as const, text: printReceipt.error instanceof ApiError ? printReceipt.error.message : "Couldn't reach the printer. Please try again." }
    : printReceipt.data
      ? printReceipt.data.printFailedAt
        ? { tone: "error" as const, text: "PRINT FAILED — check the receipt printer." }
        : { tone: "ok" as const, text: "Receipt sent to the printer." }
      : null;
  return (
    <DocumentPreviewOverlay
      kind="RECEIPT"
      path={`/documents/receipts/${receiptId}`}
      onBack={onBack}
      onPrint={() => printReceipt.mutate(receiptId)}
      printing={printReceipt.isPending}
      printMessage={message}
    />
  );
}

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
  // Online orders only (see availableOptions below). The customer paid the
  // delivery platform, so this records the sale without ever claiming money
  // arrived at the counter — it is on no reconciliation rail, so it can't
  // inflate expected cash or create an M-Pesa/card shortage
  // (domain/paymentRails.ts).
  // Online orders settled AT THE COUNTER (§ online settlement, 2026-09-19).
  // Ordinary Cash/M-Pesa/Card payments carrying an "Online ..." channel,
  // exactly like the three M-Pesa rails above: the money lands in the normal
  // Cash, M-Pesa and Card accounts, and the channel is what the receipt and
  // the payment history show. There is no separate financial "Online"
  // account — ONLINE says where the order came from, not where the money
  // went.
  { key: "ONLINE_CASH", methodCode: "CASH", channel: ONLINE_PAYMENT_CHANNELS.CASH, label: "Online Cash" },
  { key: "ONLINE_MPESA", methodCode: "MPESA", channel: ONLINE_PAYMENT_CHANNELS.MPESA, label: "Online M-Pesa" },
  { key: "ONLINE_CARD", methodCode: "CARD", channel: ONLINE_PAYMENT_CHANNELS.CARD, label: "Online Card" },
  // Deliberately in NO selector: "Paid Online" is the state of an order the
  // delivery platform already collected for, not money a cashier takes at
  // settlement. It has its own action on the bill — the "Mark as paid
  // online" button above the method buttons — and every historical payment
  // recorded against it stays as it is.
  { key: "ONLINE", methodCode: "ONLINE", channel: null, label: "Paid Online" },
];

/**
 * Which buttons the cashier sees — and that is the only thing that differs
 * between the two (§ online settlement, 2026-09-19).
 *
 * DINE-IN keeps exactly the five it has always had: Cash, the three M-Pesa
 * rails, Card. No "Online ..." option ever appears on a table bill — a
 * customer sitting at T07 did not order through a delivery platform.
 *
 * ONLINE gets three: Online Cash, Online M-Pesa, Online Card. All three are
 * ordinary Cash/M-Pesa/Card payments, so the money lands in the normal
 * accounts; only the channel recorded against them says the order came from
 * the Online tile.
 *
 * "Paid Online" is in neither list. It is a payment STATE for an order the
 * platform already collected for, not a method taken at the counter.
 */
const ONLINE_OPTION_KEYS = ["ONLINE_CASH", "ONLINE_MPESA", "ONLINE_CARD"];
const DINE_IN_OPTION_KEYS = ["CASH", "MPESA_PAYBILL", "MPESA_SEND", "MPESA_POCHI", "CARD"];

function availableOptions(kind: OrderType | undefined): PaymentOption[] {
  const keys = kind === "ONLINE" ? ONLINE_OPTION_KEYS : DINE_IN_OPTION_KEYS;
  return PAYMENT_OPTIONS.filter((o) => keys.includes(o.key));
}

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

/** Who recorded a payment and who confirmed the money arrived — with a Confirm action for anyone else allowed to. */
function PaymentAccountabilityLine({ payment, viewerId, canConfirm }: { payment: PaymentDto; viewerId?: string; canConfirm: boolean }) {
  const confirm = useConfirmPaymentMutation();
  const mayConfirm = canConfirm && !payment.voidedAt && !payment.confirmedAt && payment.cashierId !== viewerId;

  return (
    <div className="flex flex-wrap items-center gap-x-3 text-xs text-neutral-600">
      <span>Recorded by {payment.cashierName}</span>
      {payment.confirmedByName ? (
        <span className="text-emerald-700">Confirmed by {payment.confirmedByName}</span>
      ) : (
        !payment.voidedAt &&
        // M-Pesa/card are only a reference typed in at the till — nothing has
        // checked the money arrived until someone confirms it.
        (payment.methodCode === "CASH" ? (
          <span className="text-amber-700">Not confirmed yet</span>
        ) : (
          <span className="font-semibold text-amber-700">
            UNVERIFIED — not yet checked against the {payment.methodCode === "MPESA" ? "M-Pesa statement" : "card terminal"}
          </span>
        ))
      )}
      {mayConfirm && (
        <button
          className="text-sage-green underline disabled:text-neutral-300"
          disabled={confirm.isPending}
          onClick={() => confirm.mutate(payment.id)}
        >
          {confirm.isPending ? "Confirming..." : "Confirm received"}
        </button>
      )}
      {confirm.isError && (
        <span className="text-red-700" role="alert">
          {confirm.error instanceof ApiError ? confirm.error.message : "Couldn't confirm."}
        </span>
      )}
    </div>
  );
}

const REFUND_STATUS_TEXT: Record<RefundRequestDto["status"], string> = {
  PENDING: "WAITING FOR MANAGER",
  APPROVED: "APPROVED — NOT YET PAID OUT",
  REJECTED: "REJECTED",
  COMPLETED: "REFUNDED",
};

/**
 * A cashier can never refund a paid bill directly (§ refunds): they
 * REQUEST one with a mandatory reason, a manager approves or rejects it
 * from the Accountability page, and only then can it be completed here.
 */
function RefundControls({ payment, refunds, canRequest }: { payment: PaymentDto; refunds: RefundRequestDto[]; canRequest: boolean }) {
  const requestRefund = useRequestRefundMutation();
  const completeRefund = useCompleteRefundMutation();
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const mine = refunds.filter((r) => r.paymentId === payment.id);

  return (
    <div className="mt-1 space-y-1">
      {mine.map((refund) => (
        <div key={refund.id} className="rounded-md bg-white/70 p-2 text-xs text-neutral-700">
          <p className="font-semibold">
            Refund {formatMoney(refund.amount)} — {REFUND_STATUS_TEXT[refund.status]}
          </p>
          <p>
            Asked by {refund.requestedByName}: "{refund.reason}"
          </p>
          {refund.decidedByName && (
            <p>
              {refund.status === "REJECTED" ? "Rejected" : "Approved"} by {refund.decidedByName}: "{refund.decisionReason}"
            </p>
          )}
          {refund.completedByName && <p>Paid out by {refund.completedByName}</p>}
          {refund.status === "APPROVED" && canRequest && (
            <button
              className="mt-1 font-medium text-burgundy underline disabled:text-neutral-300"
              disabled={completeRefund.isPending}
              onClick={() => completeRefund.mutate(refund.id)}
            >
              {completeRefund.isPending ? "Completing..." : `Complete refund — hand back ${formatMoney(refund.amount)}`}
            </button>
          )}
        </div>
      ))}
      {completeRefund.isError && (
        <p className="text-xs text-red-700" role="alert">
          {completeRefund.error instanceof ApiError ? completeRefund.error.message : "Couldn't complete the refund."}
        </p>
      )}

      {canRequest && !payment.voidedAt && !open && (
        <button className="text-xs text-burgundy underline" onClick={() => setOpen(true)}>
          Request refund
        </button>
      )}
      {open && (
        <div className="rounded-md bg-white/70 p-2 text-xs">
          <p className="mb-1 text-neutral-600">A manager must approve before any money is given back.</p>
          <input
            type="number"
            min="0"
            placeholder="Amount to refund"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            className="mb-1 min-h-8 w-full rounded border border-soft-sage px-2"
          />
          <input
            placeholder="Reason (required)"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            className="mb-1 min-h-8 w-full rounded border border-soft-sage px-2"
          />
          <div className="flex gap-3">
            <button
              className="font-medium text-burgundy underline disabled:text-neutral-300"
              disabled={!(Number(amount) > 0) || reason.trim().length < 3 || requestRefund.isPending}
              onClick={() =>
                requestRefund.mutate(
                  { paymentId: payment.id, amount: Number(amount), reason: reason.trim() },
                  {
                    onSuccess: () => {
                      setOpen(false);
                      setAmount("");
                      setReason("");
                    },
                  }
                )
              }
            >
              {requestRefund.isPending ? "Sending..." : "Send to manager"}
            </button>
            <button className="text-neutral-500 underline" onClick={() => setOpen(false)}>
              Cancel
            </button>
          </div>
          {requestRefund.isError && (
            <p className="mt-1 text-red-700" role="alert">
              {requestRefund.error instanceof ApiError ? requestRefund.error.message : "Couldn't send the request."}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

export function BillPage() {
  // /bills/:id settles a dine-in table (unchanged), /bills/session/:sessionId
  // settles one online order. An online order needs its own route because
  // the ONLINE pseudo-table it hangs off carries many open sessions at once,
  // so a table id can no longer name a single bill.
  const { id: tableId, sessionId } = useParams<{ id?: string; sessionId?: string }>();
  const target = sessionId ? { tableSessionId: sessionId } : tableId ? { tableId } : null;
  const navigate = useNavigate();
  const { user } = useAuth();
  const canApplyDiscounts = user?.role === "MANAGER" || user?.role === "OWNER";
  // Defense in depth against a waiter reaching this screen by navigating to
  // /bills/:id directly (the "Settle Bill" link itself is already hidden
  // from them in TableOrderPage) — matches ROLE_PERMISSIONS.SETTLE_PAYMENT,
  // which the server enforces regardless of what this page does anyway.
  const canSettle = hasPermission(user?.role, "SETTLE_PAYMENT");
  const canVoidPayment = hasPermission(user?.role, "VOID_PAYMENT");
  const canConfirmPayment = hasPermission(user?.role, "CONFIRM_PAYMENT");
  const canRequestRefund = hasPermission(user?.role, "REQUEST_REFUND");

  const openBill = useOpenBillMutation();
  const [billId, setBillId] = useState<string | null>(null);
  const bill = useBillQuery(billId);
  const recordPayment = useRecordPaymentMutation();
  const [preview, setPreview] = useState<{ kind: "BILL" } | { kind: "RECEIPT"; receiptId: string } | null>(null);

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
    if (!target || hasOpenedBill.current || !canSettle) return;
    hasOpenedBill.current = true;
    openBill.mutate(target, { onSuccess: (data) => setBillId(data.bill.id) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tableId, sessionId, canSettle]);

  // Cash is the starting selection on a table bill, Online Cash on an online
  // one — the first button in each list, so the default is never a hidden
  // option. Only the first load sets it, so a cashier who has already chosen
  // never has it moved underneath them.
  const defaultedForKind = useRef(false);
  useEffect(() => {
    if (defaultedForKind.current || !bill.data) return;
    defaultedForKind.current = true;
    if (bill.data.kind === "ONLINE") setSelectedOptionKey("ONLINE_CASH");
  }, [bill.data]);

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
        <span className="font-medium text-neutral-700">
          {bill.data.kind === "DINE_IN" ? `Table ${bill.data.tableNumber}` : bill.data.tableNumber}
        </span>
        <StatusBadge status={bill.data.status} />
      </>
    ) : null
  );

  if (!canSettle) {
    return <Navigate to={sessionId ? `/online/${sessionId}` : tableId ? `/tables/${tableId}` : "/"} replace />;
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
  const paymentOptions = availableOptions(billData.kind);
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
          {!isSettled && !isVoided && (
            <div className="mt-2 text-right">
              <button className="text-sm text-sage-green underline" onClick={() => setPreview({ kind: "BILL" })}>
                Preview Bill
              </button>
            </div>
          )}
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

        {!isSettled && billData.payments.length > 0 && (
          <div className="mb-6 rounded-lg border border-soft-sage bg-white shadow-sm p-4">
            <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-neutral-500">Payments so far</h2>
            {billData.payments.map((payment) => (
              <div key={payment.id} className="mb-2 border-b border-soft-sage/60 pb-2 text-sm last:border-0 last:pb-0">
                <div className="flex items-center justify-between">
                  <span className={payment.voidedAt ? "text-neutral-400 line-through" : undefined}>
                    {payment.channel ?? METHOD_LABELS[payment.methodCode]} · {formatMoney(payment.amount)}
                    {Number(payment.change) > 0 &&
                      ` (handed over ${formatMoney(payment.amountTendered)}, change ${formatMoney(payment.change)})`}
                    {payment.reference && ` · Ref: ${payment.reference}`}
                  </span>
                  <span className="flex items-center gap-3 text-xs text-neutral-500">
                    {payment.receipt && (
                      <button
                        className="underline"
                        onClick={() => setPreview({ kind: "RECEIPT", receiptId: payment.receipt!.id })}
                      >
                        Receipt
                      </button>
                    )}
                    {new Date(payment.createdAt).toLocaleTimeString()}
                  </span>
                </div>
                <PaymentAccountabilityLine payment={payment} viewerId={user?.id} canConfirm={canConfirmPayment} />
              </div>
            ))}
            <p className="mt-1 text-xs text-neutral-500">
              This bill is still owed {formatMoney(billData.balance)} — it stays pending until fully paid.
            </p>
          </div>
        )}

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
            <p className="mb-3 font-medium">
              {billData.kind === "ONLINE"
                ? "Bill settled. This online order is closed."
                : "Bill settled. The table is now available."}
            </p>
            {billData.payments.map(
              (payment) =>
                payment.receipt && (
                  <div key={payment.id} className="mb-2 text-sm">
                    <div className="flex items-center justify-between">
                      <span className={payment.voidedAt ? "text-neutral-400 line-through" : undefined}>
                        Receipt #{payment.receipt.receiptNumber} — {payment.channel ?? METHOD_LABELS[payment.methodCode]}{" "}
                        ({formatMoney(payment.amount)}
                        {Number(payment.change) > 0 &&
                          ` — handed over ${formatMoney(payment.amountTendered)}, change ${formatMoney(payment.change)}`}
                        )
                        {payment.reference && ` · Ref: ${payment.reference}`}
                      </span>
                      <div className="flex items-center gap-3">
                        <button
                          className="underline"
                          onClick={() => setPreview({ kind: "RECEIPT", receiptId: payment.receipt!.id })}
                        >
                          Preview / Print
                        </button>
                        {canVoidPayment && !payment.voidedAt && <VoidPaymentControl paymentId={payment.id} />}
                      </div>
                    </div>
                    {payment.voidedAt && (
                      <p className="text-xs text-neutral-500">
                        Voided by {payment.voidedByName} — {payment.voidReason}
                      </p>
                    )}
                    <PaymentAccountabilityLine payment={payment} viewerId={user?.id} canConfirm={canConfirmPayment} />
                    <RefundControls payment={payment} refunds={billData.refunds} canRequest={canRequestRefund} />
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

            {/* An order the platform already collected for needs closing
                without any money changing hands here. It is deliberately NOT
                one of the method buttons below — those are for money the
                cashier is taking right now — but it still has to be
                recordable, or such an order could never be settled at all. */}
            {billData.kind === "ONLINE" && (
              <div className="mb-4 rounded-lg border border-dashed border-soft-sage bg-neutral-50 p-3">
                <p className="mb-2 text-xs text-neutral-600">
                  Already paid on the delivery platform? No money is taken at the counter — it is recorded
                  as <span className="font-medium">Paid Online</span> and stays out of your Cash, M-Pesa
                  and Card balances.
                </p>
                <Button
                  variant="secondary"
                  disabled={recordPayment.isPending}
                  onClick={() =>
                    recordPayment.mutate(
                      {
                        billId: billData.id,
                        methodCode: "ONLINE",
                        amount: moneyToDisplayNumber(billData.balance),
                        idempotencyKey: crypto.randomUUID(),
                      },
                      { onSuccess: (data) => setLastResult({ change: data.change, receiptId: data.receipt.id }) }
                    )
                  }
                >
                  Mark as paid online
                </Button>
              </div>
            )}

            {recordPayment.isError && (
              <p className="mb-3 rounded-md bg-red-50 p-3 text-sm text-red-700" role="alert">
                {recordPayment.error instanceof ApiError
                  ? recordPayment.error.message
                  : "Payment failed. Please try again."}
              </p>
            )}

            <label className="mb-1 block text-sm font-medium">
              Payment Method
              {billData.kind === "ONLINE" && (
                <span className="ml-1 font-normal text-neutral-500">— how was this actually paid?</span>
              )}
            </label>
            {/* On an online order the choice decides which balance the money
                lands in, so say so plainly rather than leaving the cashier to
                infer it. */}
            {billData.kind === "ONLINE" && (
              <p className="mb-2 text-xs text-neutral-500">
                Goes into your normal {METHOD_LABELS[selectedOption.methodCode]} balance and shift count —
                there is no separate Online account.
              </p>
            )}
            <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
              {paymentOptions.map((option) => (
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
      {preview?.kind === "RECEIPT" && <ReceiptPreview receiptId={preview.receiptId} onBack={() => setPreview(null)} />}
      {/* Read-only here: printing the bill stays the waiter's audited Print Bill on the order screen. */}
      {preview?.kind === "BILL" && target && (
        <DocumentPreviewOverlay
          kind="BILL"
          path={sessionId ? `/documents/bills/session/${sessionId}` : `/documents/bills/table/${tableId}`}
          onBack={() => setPreview(null)}
        />
      )}
    </PageContainer>
  );
}
