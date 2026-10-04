import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button, StatusBadge } from "@bit-bladi/ui";
import { DISCREPANCY_ACCOUNTABILITY, formatMoney, hasPermission, staffRoleLabel } from "@bit-bladi/types";
import type {
  BillLedgerRow,
  DiscrepancyAccountability,
  PaymentDiscrepancyDto,
  RefundRequestDto,
  ShortageStage,
} from "@bit-bladi/types";
import { PageContainer } from "../../components/PageContainer";
import { DiscrepancyCard } from "../../components/DiscrepancyCard";
import { PendingPrintedBillsList } from "../../components/PendingBillsList";
import { usePageHeader } from "../../lib/PageHeaderContext";
import { useSocket } from "../../lib/useSocket";
import { ApiError } from "../../lib/apiClient";
import { useAuth } from "../../lib/AuthContext";
import {
  useConfirmPaymentMutation,
  usePendingPrintedBillsQuery,
  useUnconfirmedPaymentsQuery,
} from "../../lib/queries";
import {
  useAcknowledgeShortageMutation,
  useApproveShortageMutation,
  useAssignDiscrepancyMutation,
  useAssignResponsibilityMutation,
  usePrintShortageFormMutation,
  useRecordRecoveryMutation,
  useReviewShortageMutation,
  useUsersQuery,
  useWriteOffShortageMutation,
  useBillLedgerQuery,
  useDecideRefundMutation,
  useDiscrepanciesQuery,
  useRaiseDiscrepancyMutation,
  useRefundsQuery,
  useResolveDiscrepancyMutation,
} from "../../lib/managerQueries";

const WHO_LABEL: Record<DiscrepancyAccountability, string> = {
  WAITER: "Waiter",
  CASHIER: "Cashier",
  UNASSIGNED: "Manager review (nobody yet)",
};

function errorText(error: unknown, fallback: string) {
  return error instanceof ApiError ? error.message : fallback;
}

/** Assign or resolve one open discrepancy — the reason is mandatory for both. */
function DiscrepancyActions({ d }: { d: PaymentDiscrepancyDto }) {
  const assign = useAssignDiscrepancyMutation();
  const resolve = useResolveDiscrepancyMutation();
  const [mode, setMode] = useState<"assign" | "resolve" | null>(null);
  const [who, setWho] = useState<DiscrepancyAccountability | "">("");
  const [reason, setReason] = useState("");

  if (d.status !== "OPEN") return null;

  const options = DISCREPANCY_ACCOUNTABILITY.filter((a) => {
    if (a === "WAITER" && !d.waiterId) return false;
    return mode === "resolve" || a !== d.accountability;
  });

  function submit() {
    const trimmed = reason.trim();
    if (trimmed.length < 3) return;
    const done = { onSuccess: () => { setMode(null); setWho(""); setReason(""); } };
    if (mode === "assign" && who) {
      assign.mutate({ id: d.id, input: { accountability: who, reason: trimmed } }, done);
    } else if (mode === "resolve") {
      resolve.mutate({ id: d.id, input: { resolutionReason: trimmed, ...(who ? { accountability: who } : {}) } }, done);
    }
  }

  if (!mode) {
    return (
      <div className="flex gap-3 text-sm">
        <button className="font-medium text-sage-green underline" onClick={() => setMode("assign")}>
          Assign
        </button>
        <button className="font-medium text-sage-green underline" onClick={() => setMode("resolve")}>
          Resolve
        </button>
      </div>
    );
  }

  const pending = assign.isPending || resolve.isPending;
  const error = assign.error ?? resolve.error;

  return (
    <div className="space-y-2 text-sm">
      <p className="font-medium text-neutral-700">
        {mode === "assign" ? "Assign who carries this" : "Resolve — this decision is permanent"}
      </p>
      <select
        value={who}
        onChange={(e) => setWho(e.target.value as DiscrepancyAccountability | "")}
        className="min-h-9 w-full rounded-md border border-soft-sage bg-white px-2"
      >
        <option value="">{mode === "assign" ? "Choose..." : `Keep as: ${WHO_LABEL[d.accountability]}`}</option>
        {options.map((a) => (
          <option key={a} value={a}>
            {WHO_LABEL[a]}
            {a === "WAITER" && d.waiterName ? ` — ${d.waiterName}` : ""}
            {a === "CASHIER" && d.cashierName ? ` — ${d.cashierName}` : ""}
          </option>
        ))}
      </select>
      <textarea
        placeholder="Reason (required)"
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        className="min-h-16 w-full rounded-md border border-soft-sage px-2 py-1"
      />
      <div className="flex gap-3">
        <Button
          onClick={submit}
          disabled={pending || reason.trim().length < 3 || (mode === "assign" && !who)}
        >
          {pending ? "Saving..." : mode === "assign" ? "Assign" : "Resolve"}
        </Button>
        <button className="text-neutral-500 underline" onClick={() => setMode(null)}>
          Cancel
        </button>
      </div>
      {error && (
        <p className="text-red-700" role="alert">
          {errorText(error, "Couldn't save that decision.")}
        </p>
      )}
    </div>
  );
}


/** The nine workflow stages, as a manager reads them, with the tone each deserves. */
const STAGE_STYLE: Record<ShortageStage, { label: string; className: string }> = {
  AWAITING_REVIEW: { label: "Awaiting review", className: "bg-amber-100 text-amber-900" },
  AWAITING_RESPONSIBILITY: { label: "Awaiting responsibility", className: "bg-amber-100 text-amber-900" },
  AWAITING_SIGNATURE: { label: "Awaiting signature", className: "bg-blue-100 text-blue-900" },
  AWAITING_APPROVAL: { label: "Awaiting manager approval", className: "bg-blue-100 text-blue-900" },
  POSTED: { label: "Posted — outstanding", className: "bg-red-100 text-red-800" },
  OUTSTANDING: { label: "Outstanding", className: "bg-red-100 text-red-800" },
  PARTIALLY_RECOVERED: { label: "Partially recovered", className: "bg-orange-100 text-orange-900" },
  RECOVERED: { label: "Recovered", className: "bg-emerald-100 text-emerald-900" },
  WRITTEN_OFF: { label: "Written off", className: "bg-neutral-200 text-neutral-700" },
};

function StageBadge({ stage }: { stage: ShortageStage }) {
  const style = STAGE_STYLE[stage];
  return (
    <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide ${style.className}`}>
      {style.label}
    </span>
  );
}

/**
 * Naming who carries a shortage: any active member of staff, as a person
 * and an amount, with more than one person allowed. The list comes from
 * the real user table — nothing here is hard-coded to waiter or cashier,
 * and the role is shown beside the name only so the manager knows who they
 * are picking.
 */
function AssignResponsibility({ d, onDone }: { d: PaymentDiscrepancyDto; onDone: () => void }) {
  const users = useUsersQuery();
  const assign = useAssignResponsibilityMutation();
  const [lines, setLines] = useState<{ userId: string; amount: string }[]>(
    d.assignments.length > 0
      ? d.assignments.map((a) => ({ userId: a.userId, amount: a.amount }))
      : [{ userId: "", amount: d.shortageAmount }]
  );

  const active = (users.data ?? []).filter((u) => u.isActive);
  const total = lines.reduce((sum, l) => sum + (Number(l.amount) || 0), 0);
  const shortage = Number(d.shortageAmount);
  const overAssigned = total > shortage + 0.005;
  const duplicate = new Set(lines.map((l) => l.userId)).size !== lines.length;
  const valid = lines.every((l) => l.userId && Number(l.amount) > 0) && !overAssigned && !duplicate;

  return (
    <div className="space-y-2 rounded-md border border-soft-sage bg-soft-sage/10 p-3 text-sm">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-neutral-500">Who carries this?</p>
      {lines.map((line, index) => (
        <div key={index} className="flex flex-wrap items-center gap-2">
          <select
            value={line.userId}
            onChange={(e) =>
              setLines((prev) => prev.map((l, i) => (i === index ? { ...l, userId: e.target.value } : l)))
            }
            className="min-h-9 min-w-0 flex-1 rounded border border-soft-sage bg-white px-2 text-sm"
          >
            <option value="">Choose a person...</option>
            {active.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name} — {staffRoleLabel(u.role, u.title)}
              </option>
            ))}
          </select>
          <input
            type="number"
            min="0"
            step="any"
            value={line.amount}
            onChange={(e) =>
              setLines((prev) => prev.map((l, i) => (i === index ? { ...l, amount: e.target.value } : l)))
            }
            aria-label="Amount this person carries"
            className="min-h-9 w-28 rounded border border-soft-sage bg-white px-2 text-sm"
          />
          {lines.length > 1 && (
            <button
              className="px-1 text-neutral-400"
              title="Remove this person"
              onClick={() => setLines((prev) => prev.filter((_, i) => i !== index))}
            >
              ×
            </button>
          )}
        </div>
      ))}
      <button
        className="text-[11px] font-medium text-sage-green"
        onClick={() => setLines((prev) => [...prev, { userId: "", amount: "" }])}
      >
        + Share with another person
      </button>

      <p className={overAssigned ? "text-xs font-semibold text-red-700" : "text-xs text-neutral-600"}>
        Assigned {formatMoney(total)} of {formatMoney(shortage)}
        {!overAssigned && shortage - total > 0.005 && (
          // Never written off automatically — it stays somebody's problem.
          <span className="text-amber-800"> · {formatMoney(shortage - total)} left unassigned</span>
        )}
        {overAssigned && " — more than the shortage itself"}
      </p>
      {duplicate && <p className="text-xs text-red-700">The same person is listed twice.</p>}

      <ReasonAndSave
        label="Save responsibility"
        disabled={!valid}
        pending={assign.isPending}
        error={assign.error}
        onSave={(reason) =>
          assign.mutate(
            {
              id: d.id,
              body: {
                assignments: lines.map((l) => ({ userId: l.userId, amount: Number(l.amount) })),
                reason,
              },
            },
            { onSuccess: onDone }
          )
        }
        onCancel={onDone}
      />
    </div>
  );
}

/** The mandatory-reason box every decision in this workflow shares. */
function ReasonAndSave({
  label,
  disabled,
  pending,
  error,
  onSave,
  onCancel,
  placeholder = "Reason (required)",
  optionalReason = false,
}: {
  label: string;
  disabled?: boolean;
  pending: boolean;
  error: unknown;
  onSave: (reason: string) => void;
  onCancel: () => void;
  placeholder?: string;
  optionalReason?: boolean;
}) {
  const [reason, setReason] = useState("");
  const ready = optionalReason || reason.trim().length >= 3;
  return (
    <div className="space-y-2">
      <textarea
        placeholder={placeholder}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        className="min-h-14 w-full rounded-md border border-soft-sage px-2 py-1 text-sm"
      />
      <div className="flex items-center gap-3">
        <Button onClick={() => onSave(reason.trim())} disabled={disabled || !ready || pending}>
          {pending ? "Saving..." : label}
        </Button>
        <button className="text-sm text-neutral-500 underline" onClick={onCancel}>
          Cancel
        </button>
      </div>
      {error != null && (
        <p className="text-sm text-red-700" role="alert">
          {errorText(error, "Couldn't save that.")}
        </p>
      )}
    </div>
  );
}

/** Money coming back, or a loss being accepted. Only ever on a posted shortage. */
function RecoverOrWriteOff({ d, onDone }: { d: PaymentDiscrepancyDto; onDone: () => void }) {
  const recover = useRecordRecoveryMutation();
  const writeOff = useWriteOffShortageMutation();
  const [mode, setMode] = useState<"staff" | "customer" | "writeOff">("staff");
  const [amount, setAmount] = useState(d.accountabilityOutstanding);
  const [method, setMethod] = useState("CASH");
  const [paidBy, setPaidBy] = useState(d.assignments[0]?.userId ?? "");

  const outstanding = Number(d.accountabilityOutstanding);
  const owing = d.assignments.filter((a) => Number(a.remaining) > 0);

  return (
    <div className="space-y-2 rounded-md border border-soft-sage bg-soft-sage/10 p-3 text-sm">
      <div className="flex flex-wrap gap-2">
        {(
          [
            ["staff", "Responsible person pays"],
            ["customer", "Customer pays the bill"],
            ["writeOff", "Write off"],
          ] as const
        ).map(([key, text]) => (
          <button
            key={key}
            onClick={() => setMode(key)}
            className={`rounded-full px-3 py-1 text-xs font-medium ${
              mode === key ? "bg-burgundy text-white" : "bg-white text-neutral-600 border border-soft-sage"
            }`}
          >
            {text}
          </button>
        ))}
      </div>

      {mode === "staff" && (
        <p className="text-[11px] leading-tight text-neutral-600">
          Money handed over by someone carrying this shortage. It is not a sale and never appears in the day&apos;s
          takings — the customer&apos;s bill stays unpaid.
        </p>
      )}
      {mode === "customer" && (
        <p className="text-[11px] leading-tight text-neutral-600">
          The customer settling their bill. This goes through the normal till, counts as today&apos;s takings, and the
          bill keeps its original date.
          {d.customerOutstanding !== null && <> Customer still owes {formatMoney(Number(d.customerOutstanding))}.</>}
        </p>
      )}
      {mode === "writeOff" && (
        <p className="text-[11px] leading-tight text-neutral-600">
          Accepting {formatMoney(outstanding)} as a loss. The shortage is kept in full — this is recorded beside it.
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <input
          type="number"
          min="0"
          step="any"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          aria-label="Amount"
          className="min-h-9 w-28 rounded border border-soft-sage bg-white px-2 text-sm"
        />
        {mode !== "writeOff" && (
          <select
            value={method}
            onChange={(e) => setMethod(e.target.value)}
            aria-label="Payment method"
            className="min-h-9 rounded border border-soft-sage bg-white px-2 text-sm"
          >
            <option value="CASH">Cash</option>
            <option value="MPESA">M-Pesa</option>
            <option value="CARD">Card</option>
          </select>
        )}
        {mode === "staff" && (
          <select
            value={paidBy}
            onChange={(e) => setPaidBy(e.target.value)}
            aria-label="Who is paying"
            className="min-h-9 rounded border border-soft-sage bg-white px-2 text-sm"
          >
            <option value="">Who is paying?</option>
            {owing.map((a) => (
              <option key={a.userId} value={a.userId}>
                {a.userName} — owes {formatMoney(Number(a.remaining))}
              </option>
            ))}
          </select>
        )}
      </div>

      {mode === "writeOff" ? (
        <ReasonAndSave
          label="Write off"
          disabled={!(Number(amount) > 0)}
          pending={writeOff.isPending}
          error={writeOff.error}
          onSave={(reason) =>
            writeOff.mutate({ id: d.id, body: { amount: Number(amount), reason } }, { onSuccess: onDone })
          }
          onCancel={onDone}
        />
      ) : (
        <div className="space-y-2">
          <div className="flex items-center gap-3">
            <Button
              disabled={!(Number(amount) > 0) || (mode === "staff" && !paidBy) || recover.isPending}
              onClick={() =>
                recover.mutate(
                  {
                    id: d.id,
                    body:
                      mode === "staff"
                        ? {
                            source: "RESPONSIBLE_PERSON",
                            amount: Number(amount),
                            methodCode: method,
                            paidByUserId: paidBy,
                          }
                        : { source: "CUSTOMER", amount: Number(amount), methodCode: method },
                  },
                  { onSuccess: onDone }
                )
              }
            >
              {recover.isPending ? "Recording..." : "Record"}
            </Button>
            <button className="text-sm text-neutral-500 underline" onClick={onDone}>
              Cancel
            </button>
          </div>
          {recover.error != null && (
            <p className="text-sm text-red-700" role="alert">
              {errorText(recover.error, "Couldn't record that.")}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * The whole accountability workflow for one shortage, inside the existing
 * card. Only the step that is actually next is offered, so a manager
 * working through a queue is never presented with a decision that cannot
 * be made yet.
 */
function ShortageWorkflow({ d }: { d: PaymentDiscrepancyDto }) {
  const { user } = useAuth();
  const review = useReviewShortageMutation();
  const acknowledge = useAcknowledgeShortageMutation();
  const approve = useApproveShortageMutation();
  const print = usePrintShortageFormMutation();
  const [panel, setPanel] = useState<"assign" | "money" | null>(null);

  const canDecide = hasPermission(user?.role, "REVIEW_DISCREPANCY");
  const canApprove = hasPermission(user?.role, "APPROVE_ACCOUNTABILITY");
  const canTakeMoney = hasPermission(user?.role, "RECORD_RECOVERY");
  const canPrint = hasPermission(user?.role, "PRINT_ACCOUNTABILITY");
  const outstanding = Number(d.accountabilityOutstanding);
  const unsigned = d.assignments.filter((a) => a.acknowledgedAt === null);

  // An overage has nothing to hold anyone to.
  if (Number(d.shortageAmount) <= 0) return null;

  return (
    <div className="space-y-3 border-t border-soft-sage/60 pt-3">
      <div className="flex flex-wrap items-center gap-2">
        <StageBadge stage={d.stage} />
        <span className="text-sm font-semibold text-red-700">
          {formatMoney(outstanding)} outstanding
        </span>
        {Number(d.staffRecovered) > 0 && (
          <span className="text-xs text-neutral-600">staff paid {formatMoney(Number(d.staffRecovered))}</span>
        )}
        {Number(d.customerRecovered) > 0 && (
          <span className="text-xs text-neutral-600">customer paid {formatMoney(Number(d.customerRecovered))}</span>
        )}
        {Number(d.writtenOff) > 0 && (
          <span className="text-xs text-neutral-600">written off {formatMoney(Number(d.writtenOff))}</span>
        )}
      </div>

      {d.assignments.length > 0 && (
        <ul className="space-y-1 text-sm">
          {d.assignments.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center gap-x-2">
              <span className="font-medium text-neutral-800">{a.userName}</span>
              <span className="text-xs text-neutral-500">{a.userRole}</span>
              <span className="text-neutral-700">{formatMoney(Number(a.amount))}</span>
              {Number(a.remaining) > 0 ? (
                <span className="text-xs text-red-700">owes {formatMoney(Number(a.remaining))}</span>
              ) : (
                <span className="text-xs text-emerald-700">settled</span>
              )}
              {a.acknowledgedAt ? (
                <span className="text-xs text-emerald-700">✓ signed</span>
              ) : (
                <span className="text-xs text-amber-800">not signed</span>
              )}
            </li>
          ))}
        </ul>
      )}
      {Number(d.unassignedAmount) > 0 && d.assignments.length > 0 && (
        <p className="text-xs text-amber-800">
          {formatMoney(Number(d.unassignedAmount))} is not assigned to anyone.
        </p>
      )}

      {panel === "assign" && <AssignResponsibility d={d} onDone={() => setPanel(null)} />}
      {panel === "money" && <RecoverOrWriteOff d={d} onDone={() => setPanel(null)} />}

      {panel === null && (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          {canPrint && (
            <button
              className="font-medium text-neutral-600 underline"
              onClick={() => print.mutate(d.id)}
              disabled={print.isPending}
            >
              {print.isPending ? "Printing..." : "Print form"}
            </button>
          )}
          {canDecide && d.stage === "AWAITING_REVIEW" && (
            <button
              className="font-medium text-sage-green underline"
              onClick={() => review.mutate({ id: d.id })}
              disabled={review.isPending}
            >
              Mark reviewed
            </button>
          )}
          {canDecide && !d.postedAt && (
            <button className="font-medium text-sage-green underline" onClick={() => setPanel("assign")}>
              {d.assignments.length > 0 ? "Change responsibility" : "Assign responsibility"}
            </button>
          )}
          {/* Anyone may sign for their own share; a manager records that a
              signed paper form came back. */}
          {unsigned.map((a) =>
            a.userId === user?.id || canDecide ? (
              <button
                key={a.id}
                className="font-medium text-blue-800 underline"
                onClick={() => acknowledge.mutate({ id: d.id, body: { userId: a.userId } })}
                disabled={acknowledge.isPending}
              >
                {a.userId === user?.id ? "Sign for my share" : `Record ${a.userName}'s signature`}
              </button>
            ) : null
          )}
          {canApprove && d.stage === "AWAITING_APPROVAL" && (
            <button
              className="font-semibold text-burgundy underline"
              onClick={() => approve.mutate({ id: d.id })}
              disabled={approve.isPending}
            >
              Approve &amp; post
            </button>
          )}
          {canTakeMoney && d.postedAt && outstanding > 0 && (
            <button className="font-medium text-sage-green underline" onClick={() => setPanel("money")}>
              Record recovery / write off
            </button>
          )}
        </div>
      )}

      {print.data && (
        <p className={print.data.printed ? "text-xs text-emerald-700" : "text-xs text-red-700"} role="status">
          {print.data.printed
            ? "Accountability form sent to the printer."
            : `Couldn't print: ${print.data.failureReason ?? "the printer didn't respond"}`}
        </p>
      )}
      {[review.error, acknowledge.error, approve.error, print.error].map((error, i) =>
        error != null ? (
          <p key={i} className="text-sm text-red-700" role="alert">
            {errorText(error, "Couldn't complete that step.")}
          </p>
        ) : null
      )}
    </div>
  );
}

/** Groups open, attributed discrepancies under the person carrying them. */
function byPerson(rows: PaymentDiscrepancyDto[]) {
  const groups = new Map<string, { title: string; rows: PaymentDiscrepancyDto[]; short: number }>();
  for (const d of rows) {
    const name = d.accountability === "WAITER" ? d.waiterName : d.cashierName;
    const key = `${d.accountability}:${name ?? "?"}`;
    const group = groups.get(key) ?? { title: `${d.accountability} — ${name ?? "unknown"}`, rows: [], short: 0 };
    group.rows.push(d);
    if (Number(d.difference) < 0) group.short += Math.abs(Number(d.difference));
    groups.set(key, group);
  }
  return [...groups.values()];
}

function ReviewTab() {
  const open = useDiscrepanciesQuery("OPEN");
  const rows = open.data ?? [];
  const review = rows.filter((d) => d.accountability === "UNASSIGNED");
  const groups = byPerson(rows.filter((d) => d.accountability !== "UNASSIGNED"));

  return (
    <div className="space-y-6">
      {open.isLoading && <p className="text-neutral-500">Loading...</p>}
      <section className="space-y-3">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-amber-800">
          Manager Review Required ({review.length})
        </h2>
        {review.length === 0 && <p className="text-sm text-neutral-500">Nothing waiting for review.</p>}
        {review.map((d) => (
          <DiscrepancyCard
            key={d.id}
            d={d}
            actions={
              <>
                <ShortageWorkflow d={d} />
                <DiscrepancyActions d={d} />
              </>
            }
          />
        ))}
      </section>

      <section className="space-y-4">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-red-700">
          Open Shortages By Person ({rows.length - review.length})
        </h2>
        {groups.length === 0 && <p className="text-sm text-neutral-500">No open shortages assigned to anyone.</p>}
        {groups.map((group) => (
          <div key={group.title} className="space-y-3">
            <p className="text-sm font-semibold text-neutral-800">
              {group.title} · {group.rows.length} item(s)
              {group.short > 0 && <span className="text-red-700"> · {formatMoney(group.short)} short</span>}
            </p>
            {group.rows.map((d) => (
              <DiscrepancyCard
            key={d.id}
            d={d}
            actions={
              <>
                <ShortageWorkflow d={d} />
                <DiscrepancyActions d={d} />
              </>
            }
          />
            ))}
          </div>
        ))}
      </section>
    </div>
  );
}

function RefundCard({ refund }: { refund: RefundRequestDto }) {
  const decide = useDecideRefundMutation();
  const [reason, setReason] = useState("");

  return (
    <div className="rounded-lg border border-soft-sage bg-white p-4 shadow-sm">
      <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium">
          Refund {formatMoney(refund.amount)} · Bill #{refund.billNumber} · Table {refund.tableNumber}
        </span>
        <StatusBadge status={refund.status} />
      </div>
      <div className="grid grid-cols-[auto_1fr] gap-x-4 text-sm text-neutral-700">
        <span className="text-neutral-500">Waiter</span>
        <span>{refund.waiterName ?? "—"}</span>
        <span className="text-neutral-500">Paid</span>
        <span>
          {formatMoney(refund.paymentAmount)} by {refund.channel ?? refund.methodCode} · recorded by {refund.paymentCashierName}
        </span>
        <span className="text-neutral-500">Asked by</span>
        <span>
          {refund.requestedByName} · {new Date(refund.createdAt).toLocaleString()}
        </span>
        <span className="text-neutral-500">Reason</span>
        <span className="italic">"{refund.reason}"</span>
        {refund.decidedByName && (
          <>
            <span className="text-neutral-500">Decision</span>
            <span>
              {refund.status === "REJECTED" ? "Rejected" : "Approved"} by {refund.decidedByName}: "{refund.decisionReason}"
            </span>
          </>
        )}
        {refund.completedByName && (
          <>
            <span className="text-neutral-500">Paid out</span>
            <span>
              by {refund.completedByName}
              {refund.completedAt ? ` · ${new Date(refund.completedAt).toLocaleString()}` : ""}
            </span>
          </>
        )}
      </div>

      {refund.status === "PENDING" && (
        <div className="mt-3 space-y-2 border-t border-soft-sage/60 pt-3">
          <input
            placeholder="Decision reason (required)"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            className="min-h-9 w-full rounded-md border border-soft-sage px-2 text-sm"
          />
          <div className="flex gap-2">
            <Button
              disabled={decide.isPending || reason.trim().length < 3}
              onClick={() => decide.mutate({ id: refund.id, decision: "approve", decisionReason: reason.trim() })}
            >
              Approve
            </Button>
            <Button
              variant="danger"
              disabled={decide.isPending || reason.trim().length < 3}
              onClick={() => decide.mutate({ id: refund.id, decision: "reject", decisionReason: reason.trim() })}
            >
              Reject
            </Button>
          </div>
          {decide.isError && (
            <p className="text-sm text-red-700" role="alert">
              {errorText(decide.error, "Couldn't record the decision.")}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function RefundsTab() {
  const refunds = useRefundsQuery();
  const all = refunds.data ?? [];
  const pending = all.filter((r) => r.status === "PENDING");
  const approved = all.filter((r) => r.status === "APPROVED");
  const history = all.filter((r) => r.status === "REJECTED" || r.status === "COMPLETED");

  return (
    <div className="space-y-6">
      {refunds.isLoading && <p className="text-neutral-500">Loading...</p>}
      {[
        { title: "Waiting for your decision", rows: pending, empty: "No refund requests waiting." },
        { title: "Approved — not yet paid out", rows: approved, empty: "None." },
        { title: "History", rows: history, empty: "No refunds yet." },
      ].map((section) => (
        <section key={section.title} className="space-y-3">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-neutral-600">
            {section.title} ({section.rows.length})
          </h2>
          {section.rows.length === 0 && <p className="text-sm text-neutral-500">{section.empty}</p>}
          {section.rows.map((r) => (
            <RefundCard key={r.id} refund={r} />
          ))}
        </section>
      ))}
    </div>
  );
}

/** A manager recording a shortage on a specific bill — amounts default to the bill's own figures. */
function RaiseShortageForm({ bill, onDone }: { bill: BillLedgerRow; onDone: () => void }) {
  const raise = useRaiseDiscrepancyMutation();
  const [who, setWho] = useState<DiscrepancyAccountability>("UNASSIGNED");
  const [reason, setReason] = useState("");
  const [expected, setExpected] = useState("");
  const [actual, setActual] = useState("");

  return (
    <div className="mt-2 space-y-2 rounded-md bg-neutral-50 p-3 text-sm">
      <p className="text-xs text-neutral-600">
        Leave the amounts blank to use the bill's own records: due {formatMoney(bill.amountDue)}, received{" "}
        {formatMoney(bill.amountReceived)}. Only type amounts if the real money differs from what the POS holds.
      </p>
      <div className="flex flex-wrap gap-2">
        <input
          type="number"
          min="0"
          placeholder={`Expected (${bill.amountDue})`}
          value={expected}
          onChange={(e) => setExpected(e.target.value)}
          className="min-h-9 w-40 rounded-md border border-soft-sage px-2"
        />
        <input
          type="number"
          min="0"
          placeholder={`Actual (${bill.amountReceived})`}
          value={actual}
          onChange={(e) => setActual(e.target.value)}
          className="min-h-9 w-40 rounded-md border border-soft-sage px-2"
        />
        <select
          value={who}
          onChange={(e) => setWho(e.target.value as DiscrepancyAccountability)}
          className="min-h-9 rounded-md border border-soft-sage bg-white px-2"
        >
          <option value="UNASSIGNED">Manager review — not known yet</option>
          {bill.waiterName && <option value="WAITER">Waiter — {bill.waiterName}</option>}
          <option value="CASHIER">Cashier who recorded the payment</option>
        </select>
      </div>
      <textarea
        placeholder="Why — what happened (required)"
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        className="min-h-16 w-full rounded-md border border-soft-sage px-2 py-1"
      />
      <div className="flex gap-3">
        <Button
          disabled={raise.isPending || reason.trim().length < 3}
          onClick={() =>
            raise.mutate(
              {
                billId: bill.billId,
                accountability: who,
                reason: reason.trim(),
                ...(expected.trim() ? { expectedAmount: Number(expected) } : {}),
                ...(actual.trim() ? { actualAmount: Number(actual) } : {}),
              },
              { onSuccess: onDone }
            )
          }
        >
          {raise.isPending ? "Recording..." : "Record discrepancy"}
        </Button>
        <button className="text-neutral-500 underline" onClick={onDone}>
          Cancel
        </button>
      </div>
      {raise.isError && (
        <p className="text-red-700" role="alert">
          {errorText(raise.error, "Couldn't record that.")}
        </p>
      )}
    </div>
  );
}

/** One bill's permanent ownership record. Confirming a payment you recorded yourself is refused by the server. */
function LedgerRow({ bill }: { bill: BillLedgerRow }) {
  const confirm = useConfirmPaymentMutation();
  const [raising, setRaising] = useState(false);
  const short = Number(bill.difference) < -0.005;

  return (
    <div className="rounded-lg border border-soft-sage bg-white p-3 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <span className="font-medium">
          Bill #{bill.billNumber} · Table {bill.tableNumber} · Order {bill.orderNumbers.map((n) => `#${n}`).join(", ")}
        </span>
        <div className="flex items-center gap-2">
          {bill.openDiscrepancies > 0 && (
            <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-900">
              {bill.openDiscrepancies} open discrepancy
            </span>
          )}
          <StatusBadge status={bill.status} />
        </div>
      </div>
      <div className="mt-1 grid grid-cols-2 gap-x-4 text-xs text-neutral-700 sm:grid-cols-4">
        <span>Waiter: {bill.waiterName ?? "—"}</span>
        <span>Opened by: {bill.openedByName}</span>
        <span>
          Printed: {bill.printedAt ? new Date(bill.printedAt).toLocaleTimeString() : "no"}
          {bill.printedByName ? ` (${bill.printedByName})` : ""}
        </span>
        <span>{new Date(bill.createdAt).toLocaleString()}</span>
        <span>Due: {formatMoney(bill.amountDue)}</span>
        <span>Received: {formatMoney(bill.amountReceived)}</span>
        <span className={short ? "font-semibold text-red-700" : undefined}>
          Difference: {formatMoney(bill.difference)}
        </span>
        {Number(bill.refundedTotal) > 0 && <span className="text-burgundy">Refunded: {formatMoney(bill.refundedTotal)}</span>}
      </div>
      {bill.payments.length > 0 && (
        <ul className="mt-2 space-y-0.5 text-xs text-neutral-600">
          {bill.payments.map((p) => (
            <li key={p.paymentId} className={p.voided ? "line-through text-neutral-400" : undefined}>
              {p.channel ?? p.methodCode} {formatMoney(p.amount)}
              {p.reference ? ` · ${p.reference}` : ""} · recorded by {p.recordedByName} ·{" "}
              {p.confirmedByName ? (
                <span className="text-emerald-700">confirmed by {p.confirmedByName}</span>
              ) : p.voided ? (
                "voided"
              ) : (
                <>
                  <span className="text-amber-700">not confirmed</span>
                  {" "}
                  <button
                    className="text-sage-green underline disabled:text-neutral-300"
                    disabled={confirm.isPending}
                    onClick={() => confirm.mutate(p.paymentId)}
                  >
                    confirm
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {confirm.isError && (
        <p className="mt-1 text-xs text-red-700" role="alert">
          {errorText(confirm.error, "Couldn't confirm.")}
        </p>
      )}
      {!raising ? (
        <button className="mt-2 text-xs font-medium text-burgundy underline" onClick={() => setRaising(true)}>
          Record a shortage / discrepancy on this bill
        </button>
      ) : (
        <RaiseShortageForm bill={bill} onDone={() => setRaising(false)} />
      )}
    </div>
  );
}

function BillsTab() {
  const pendingPrinted = usePendingPrintedBillsQuery();
  const ledger = useBillLedgerQuery(100);
  const [onlyProblems, setOnlyProblems] = useState(true);
  const rows = useMemo(
    () =>
      (ledger.data ?? []).filter(
        (b) => !onlyProblems || b.status === "OPEN" || Number(b.difference) < -0.005 || b.openDiscrepancies > 0
      ),
    [ledger.data, onlyProblems]
  );

  return (
    <div className="space-y-6">
      <section className="space-y-2">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-amber-800">
          Printed Bills Waiting For Payment ({pendingPrinted.data?.length ?? 0})
        </h2>
        <PendingPrintedBillsList rows={pendingPrinted.data ?? []} canOpen />
      </section>

      <section className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-neutral-600">Bill Ownership Ledger</h2>
          <label className="flex items-center gap-2 text-xs text-neutral-600">
            <input type="checkbox" checked={onlyProblems} onChange={(e) => setOnlyProblems(e.target.checked)} />
            Only unpaid, short, or disputed bills
          </label>
        </div>
        {ledger.isLoading && <p className="text-neutral-500">Loading...</p>}
        {ledger.data && rows.length === 0 && <p className="text-sm text-neutral-500">No bills to show.</p>}
        <div className="space-y-2">
          {rows.map((bill) => (
            <LedgerRow key={bill.billId} bill={bill} />
          ))}
        </div>
      </section>
    </div>
  );
}

function HistoryTab() {
  const resolved = useDiscrepanciesQuery("RESOLVED");
  return (
    <div className="space-y-3">
      {resolved.isLoading && <p className="text-neutral-500">Loading...</p>}
      {resolved.data?.length === 0 && <p className="text-sm text-neutral-500">No resolved discrepancies yet.</p>}
      {resolved.data?.map((d) => (
        <DiscrepancyCard key={d.id} d={d} />
      ))}
    </div>
  );
}

const METHOD_TEXT: Record<string, string> = { CASH: "Cash", MPESA: "M-Pesa", CARD: "Card" };

/**
 * Production hardening H4: M-Pesa and card payments are recorded from a
 * reference typed in at the till — nothing checks them automatically (there
 * is no M-Pesa API connection). This is the list of payments still waiting
 * for a person to check them against the M-Pesa statement or the card
 * terminal's report. The person who recorded a payment can't confirm it
 * (enforced by the server, not just hidden here).
 */
function VerifyPaymentsTab() {
  const { user } = useAuth();
  const [includeCash, setIncludeCash] = useState(false);
  const payments = useUnconfirmedPaymentsQuery(includeCash);
  const confirm = useConfirmPaymentMutation();

  return (
    <div>
      <p className="mb-3 text-sm text-neutral-600">
        These payments were recorded but nobody has checked the money actually arrived. Find each M-Pesa reference
        on the M-Pesa statement (or the card payment on the terminal's report) before pressing Confirm.
      </p>
      <label className="mb-3 flex items-center gap-2 text-sm text-neutral-600">
        <input type="checkbox" checked={includeCash} onChange={(e) => setIncludeCash(e.target.checked)} />
        Include cash payments
      </label>
      {confirm.isError && (
        <p className="mb-3 rounded-md bg-red-50 p-3 text-sm text-red-700" role="alert">
          {errorText(confirm.error, "Couldn't confirm the payment.")}
        </p>
      )}
      {payments.isLoading && <p className="text-sm text-neutral-500">Loading...</p>}
      {payments.data && payments.data.length === 0 && (
        <p className="rounded-lg border border-soft-sage bg-white p-4 text-sm text-emerald-700">
          Nothing waiting — every {includeCash ? "" : "M-Pesa and card "}payment has been checked.
        </p>
      )}
      {payments.data && payments.data.length > 0 && (
        <div className="overflow-x-auto rounded-lg border border-soft-sage bg-white">
          <table className="w-full text-sm">
            <thead className="text-left text-xs uppercase tracking-wide text-neutral-500">
              <tr>
                <th className="p-2">When</th>
                <th className="p-2">Method</th>
                <th className="p-2">Reference</th>
                <th className="p-2 text-right">Amount</th>
                <th className="p-2">Bill</th>
                <th className="p-2">Recorded by</th>
                <th className="p-2" />
              </tr>
            </thead>
            <tbody>
              {payments.data.map((p) => {
                const ownPayment = p.cashierId === user?.id;
                return (
                  <tr key={p.paymentId} className="border-t border-soft-sage/60">
                    <td className="p-2 text-neutral-600">{new Date(p.createdAt).toLocaleString()}</td>
                    <td className="p-2">
                      {p.channel ?? METHOD_TEXT[p.methodCode] ?? p.methodCode}
                      {p.methodCode !== "CASH" && <span className="ml-1 text-xs font-semibold text-amber-700">UNVERIFIED</span>}
                    </td>
                    <td className="p-2 font-mono">{p.reference ?? "—"}</td>
                    <td className="p-2 text-right font-medium">{formatMoney(p.amount)}</td>
                    <td className="p-2 text-neutral-600">
                      #{p.billNumber} · {p.tableNumber}
                    </td>
                    <td className="p-2 text-neutral-600">{p.cashierName}</td>
                    <td className="p-2 text-right">
                      {ownPayment ? (
                        <span className="text-xs text-neutral-400">You recorded it</span>
                      ) : (
                        <Button
                          variant="secondary"
                          disabled={confirm.isPending}
                          onClick={() => confirm.mutate(p.paymentId)}
                        >
                          Confirm
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

const TABS = [
  { key: "review", label: "Review" },
  { key: "verify", label: "Verify payments" },
  { key: "refunds", label: "Refunds" },
  { key: "bills", label: "Bills" },
  { key: "history", label: "Resolved" },
] as const;

/**
 * The manager's accountability desk: discrepancies needing review or a
 * decision, refund requests to approve or reject, the bill ownership
 * ledger, and the permanent history. Nothing here edits a bill or payment —
 * every action creates or decides a record beside them, with a reason.
 */
export function AccountabilityPage() {
  usePageHeader(<h1 className="text-base font-semibold text-neutral-800">Accountability</h1>);
  const [tab, setTab] = useState<(typeof TABS)[number]["key"]>("review");
  const openCount = useDiscrepanciesQuery("OPEN").data?.length ?? 0;
  const pendingRefunds = useRefundsQuery("PENDING").data?.length ?? 0;
  const unverified = useUnconfirmedPaymentsQuery(false).data?.length ?? 0;

  // Live updates: any new/decided discrepancy or refund, or a payment,
  // refreshes this desk immediately; each query's own polling is the
  // fallback when the socket can't connect (§11).
  const socket = useSocket();
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!socket) return;
    const refresh = () => {
      queryClient.invalidateQueries({ queryKey: ["discrepancies"] });
      queryClient.invalidateQueries({ queryKey: ["refunds"] });
      queryClient.invalidateQueries({ queryKey: ["bills"] });
    };
    const events = ["accountability.updated", "refund.updated", "payment.completed", "payment.confirmed", "payment.voided"];
    for (const event of events) socket.on(event, refresh);
    return () => {
      for (const event of events) socket.off(event, refresh);
    };
  }, [socket, queryClient]);

  return (
    <PageContainer wide>
      <div className="mb-4 flex flex-wrap gap-2">
        {TABS.map((t) => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={`rounded-full px-3 py-1 text-sm ${
              tab === t.key ? "bg-sage-green text-white" : "border border-soft-sage bg-white text-neutral-600"
            }`}
          >
            {t.label}
            {t.key === "review" && openCount > 0 && ` (${openCount})`}
            {t.key === "refunds" && pendingRefunds > 0 && ` (${pendingRefunds})`}
            {t.key === "verify" && unverified > 0 && ` (${unverified})`}
          </button>
        ))}
      </div>
      {tab === "review" && <ReviewTab />}
      {tab === "verify" && <VerifyPaymentsTab />}
      {tab === "refunds" && <RefundsTab />}
      {tab === "bills" && <BillsTab />}
      {tab === "history" && <HistoryTab />}
    </PageContainer>
  );
}
