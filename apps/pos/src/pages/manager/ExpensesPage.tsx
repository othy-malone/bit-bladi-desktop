import { useMemo, useState } from "react";
import { formatMoney } from "@bit-bladi/types";
import type { ExpensePaymentMethod } from "@bit-bladi/types";
import { Button } from "@bit-bladi/ui";
import { PageContainer } from "../../components/PageContainer";
import { usePageHeader } from "../../lib/PageHeaderContext";
import { ApiError } from "../../lib/apiClient";
import {
  useCreateExpenseCategoryMutation,
  useCreateExpenseMutation,
  useCreateWithdrawalMutation,
  useExpenseCategoriesQuery,
  useExpensesQuery,
  useVoidExpenseMutation,
  useVoidWithdrawalMutation,
  useWithdrawalsQuery,
} from "../../lib/managerQueries";

const PAYMENT_METHODS: { value: ExpensePaymentMethod; label: string }[] = [
  { value: "CASH", label: "Cash" },
  { value: "MPESA", label: "M-Pesa" },
  { value: "CARD", label: "Card" },
];

type FilterPreset = "today" | "week" | "month" | "year" | "custom";

function startOfToday(): Date {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}
function startOfWeek(): Date {
  const d = startOfToday();
  const offset = (d.getDay() + 6) % 7;
  d.setDate(d.getDate() - offset);
  return d;
}
function startOfMonth(): Date {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), 1);
}
function startOfYear(): Date {
  return new Date(new Date().getFullYear(), 0, 1);
}

function useDateRange(preset: FilterPreset, customFrom: string, customTo: string) {
  return useMemo(() => {
    if (preset === "custom") {
      return { from: customFrom || undefined, to: customTo || undefined };
    }
    const from =
      preset === "today"
        ? startOfToday()
        : preset === "week"
          ? startOfWeek()
          : preset === "month"
            ? startOfMonth()
            : startOfYear();
    return { from: from.toISOString(), to: undefined };
  }, [preset, customFrom, customTo]);
}

function FilterBar({
  preset,
  setPreset,
  customFrom,
  setCustomFrom,
  customTo,
  setCustomTo,
}: {
  preset: FilterPreset;
  setPreset: (p: FilterPreset) => void;
  customFrom: string;
  setCustomFrom: (v: string) => void;
  customTo: string;
  setCustomTo: (v: string) => void;
}) {
  const options: { value: FilterPreset; label: string }[] = [
    { value: "today", label: "Today" },
    { value: "week", label: "This Week" },
    { value: "month", label: "This Month" },
    { value: "year", label: "This Year" },
    { value: "custom", label: "Custom" },
  ];
  return (
    <div className="mb-3 flex flex-wrap items-center gap-2">
      {options.map((opt) => (
        <button
          key={opt.value}
          onClick={() => setPreset(opt.value)}
          className={`min-h-9 rounded-md px-3 text-sm font-medium transition ${
            preset === opt.value ? "bg-sage-green text-white" : "bg-soft-sage/30 text-neutral-600 hover:bg-soft-sage/50"
          }`}
        >
          {opt.label}
        </button>
      ))}
      {preset === "custom" && (
        <>
          <input
            type="date"
            value={customFrom}
            onChange={(e) => setCustomFrom(e.target.value)}
            className="min-h-9 rounded-md border border-soft-sage px-2 text-sm"
          />
          <span className="text-neutral-400">–</span>
          <input
            type="date"
            value={customTo}
            onChange={(e) => setCustomTo(e.target.value)}
            className="min-h-9 rounded-md border border-soft-sage px-2 text-sm"
          />
        </>
      )}
    </div>
  );
}

function VoidRowAction({ onVoid, isPending }: { onVoid: (reason: string) => void; isPending: boolean }) {
  const [voiding, setVoiding] = useState(false);
  const [reason, setReason] = useState("");

  if (!voiding) {
    return (
      <button className="text-xs text-red-600 underline" onClick={() => setVoiding(true)}>
        Void
      </button>
    );
  }

  return (
    <div className="flex items-center gap-1">
      <input
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        placeholder="Reason (required)"
        className="min-h-8 w-36 rounded border border-soft-sage px-2 text-xs"
      />
      <button
        className="text-xs font-medium text-red-600 disabled:opacity-40"
        disabled={reason.trim().length < 3 || isPending}
        onClick={() => onVoid(reason.trim())}
      >
        Confirm
      </button>
      <button className="text-xs text-neutral-400" onClick={() => setVoiding(false)}>
        Cancel
      </button>
    </div>
  );
}

function AddExpenseForm() {
  const categories = useExpenseCategoriesQuery();
  const createCategory = useCreateExpenseCategoryMutation();
  const createExpense = useCreateExpenseMutation();

  const [amount, setAmount] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [description, setDescription] = useState("");
  const [paymentMethod, setPaymentMethod] = useState<ExpensePaymentMethod>("CASH");
  const [note, setNote] = useState("");
  const [newCategoryName, setNewCategoryName] = useState("");
  const [addingCategory, setAddingCategory] = useState(false);
  const [justSaved, setJustSaved] = useState(false);

  const effectiveCategoryId = categoryId || categories.data?.[0]?.id || "";

  function reset() {
    setAmount("");
    setDescription("");
    setNote("");
  }

  function handleSubmit() {
    setJustSaved(false);
    createExpense.mutate(
      {
        amount: Number(amount),
        categoryId: effectiveCategoryId,
        description: description.trim(),
        paymentMethod,
        note: note.trim() || undefined,
      },
      { onSuccess: () => { reset(); setJustSaved(true); } }
    );
  }

  const canSubmit = Number(amount) > 0 && effectiveCategoryId && description.trim().length > 0;

  return (
    <div className="rounded-lg border border-soft-sage bg-white shadow-sm p-4">
      <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-neutral-500">Record an Expense</h2>

      {createExpense.isError && (
        <p className="mb-3 rounded-md bg-red-50 p-3 text-sm text-red-700" role="alert">
          {createExpense.error instanceof ApiError ? createExpense.error.message : "Couldn't save the expense."}
        </p>
      )}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="block">
          <span className="mb-1 block text-sm font-medium text-neutral-700">Amount (KES)</span>
          <input
            type="number"
            min="0"
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            className="min-h-11 w-full rounded-lg border border-soft-sage px-3 py-2 focus:outline-none focus:ring-2 focus:ring-sage-green"
          />
        </label>

        <label className="block">
          <span className="mb-1 block text-sm font-medium text-neutral-700">Category</span>
          <select
            value={effectiveCategoryId}
            onChange={(e) => setCategoryId(e.target.value)}
            className="min-h-11 w-full rounded-lg border border-soft-sage bg-white shadow-sm px-3 py-2 focus:outline-none focus:ring-2 focus:ring-sage-green"
          >
            {categories.data?.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>

        <label className="block sm:col-span-2">
          <span className="mb-1 block text-sm font-medium text-neutral-700">Description / Reason</span>
          <input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="e.g. Daily power expense"
            className="min-h-11 w-full rounded-lg border border-soft-sage px-3 py-2 focus:outline-none focus:ring-2 focus:ring-sage-green"
          />
        </label>

        <label className="block">
          <span className="mb-1 block text-sm font-medium text-neutral-700">Payment Method</span>
          <select
            value={paymentMethod}
            onChange={(e) => setPaymentMethod(e.target.value as ExpensePaymentMethod)}
            className="min-h-11 w-full rounded-lg border border-soft-sage bg-white shadow-sm px-3 py-2 focus:outline-none focus:ring-2 focus:ring-sage-green"
          >
            {PAYMENT_METHODS.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
          </select>
        </label>

        <label className="block">
          <span className="mb-1 block text-sm font-medium text-neutral-700">Note (optional)</span>
          <input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            className="min-h-11 w-full rounded-lg border border-soft-sage px-3 py-2 focus:outline-none focus:ring-2 focus:ring-sage-green"
          />
        </label>
      </div>

      {!addingCategory ? (
        <button className="mt-2 text-xs text-sage-green underline" onClick={() => setAddingCategory(true)}>
          + Add a custom category
        </button>
      ) : (
        <div className="mt-2 flex items-center gap-2">
          <input
            value={newCategoryName}
            onChange={(e) => setNewCategoryName(e.target.value)}
            placeholder="New category name"
            className="min-h-9 rounded-md border border-soft-sage px-2 text-sm"
          />
          <button
            className="text-sm font-medium text-sage-green disabled:opacity-40"
            disabled={!newCategoryName.trim() || createCategory.isPending}
            onClick={() =>
              createCategory.mutate(
                { name: newCategoryName.trim() },
                { onSuccess: (created) => { setCategoryId(created.id); setNewCategoryName(""); setAddingCategory(false); } }
              )
            }
          >
            Add
          </button>
          <button className="text-sm text-neutral-400" onClick={() => setAddingCategory(false)}>
            Cancel
          </button>
        </div>
      )}

      <div className="mt-4 flex items-center gap-3">
        <Button onClick={handleSubmit} disabled={!canSubmit || createExpense.isPending}>
          {createExpense.isPending ? "Saving..." : "Record Expense"}
        </Button>
        {justSaved && !createExpense.isPending && <span className="text-sm text-emerald-700">Saved.</span>}
      </div>
    </div>
  );
}

function AddWithdrawalForm() {
  const createWithdrawal = useCreateWithdrawalMutation();
  const [amount, setAmount] = useState("");
  const [paymentMethod, setPaymentMethod] = useState<ExpensePaymentMethod>("CASH");
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [justSaved, setJustSaved] = useState(false);

  const canSubmit = Number(amount) > 0 && reason.trim().length > 0;

  function handleSubmit() {
    setJustSaved(false);
    createWithdrawal.mutate(
      { amount: Number(amount), paymentMethod, reason: reason.trim(), note: note.trim() || undefined },
      {
        onSuccess: () => {
          setAmount("");
          setReason("");
          setNote("");
          setJustSaved(true);
        },
      }
    );
  }

  return (
    <div className="rounded-lg border border-soft-sage bg-white shadow-sm p-4">
      <h2 className="mb-1 text-sm font-semibold uppercase tracking-wide text-neutral-500">Record a Cash Withdrawal</h2>
      <p className="mb-3 text-xs text-neutral-500">
        Money taken out of the till (e.g. to pay a supplier). This is always recorded — it never silently
        reduces the cash balance.
      </p>

      {createWithdrawal.isError && (
        <p className="mb-3 rounded-md bg-red-50 p-3 text-sm text-red-700" role="alert">
          {createWithdrawal.error instanceof ApiError ? createWithdrawal.error.message : "Couldn't save the withdrawal."}
        </p>
      )}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="block">
          <span className="mb-1 block text-sm font-medium text-neutral-700">Amount (KES)</span>
          <input
            type="number"
            min="0"
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            className="min-h-11 w-full rounded-lg border border-soft-sage px-3 py-2 focus:outline-none focus:ring-2 focus:ring-sage-green"
          />
        </label>
        <label className="block">
          <span className="mb-1 block text-sm font-medium text-neutral-700">Taken From</span>
          <select
            value={paymentMethod}
            onChange={(e) => setPaymentMethod(e.target.value as ExpensePaymentMethod)}
            className="min-h-11 w-full rounded-lg border border-soft-sage bg-white shadow-sm px-3 py-2 focus:outline-none focus:ring-2 focus:ring-sage-green"
          >
            {PAYMENT_METHODS.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
          </select>
        </label>
        <label className="block sm:col-span-2">
          <span className="mb-1 block text-sm font-medium text-neutral-700">Reason</span>
          <input
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Supplier payment"
            className="min-h-11 w-full rounded-lg border border-soft-sage px-3 py-2 focus:outline-none focus:ring-2 focus:ring-sage-green"
          />
        </label>
        <label className="block sm:col-span-2">
          <span className="mb-1 block text-sm font-medium text-neutral-700">Note (optional)</span>
          <input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            className="min-h-11 w-full rounded-lg border border-soft-sage px-3 py-2 focus:outline-none focus:ring-2 focus:ring-sage-green"
          />
        </label>
      </div>

      <div className="mt-4 flex items-center gap-3">
        <Button variant="accent" onClick={handleSubmit} disabled={!canSubmit || createWithdrawal.isPending}>
          {createWithdrawal.isPending ? "Saving..." : "Record Withdrawal"}
        </Button>
        {justSaved && !createWithdrawal.isPending && <span className="text-sm text-emerald-700">Saved.</span>}
      </div>
    </div>
  );
}

function ExpenseHistory() {
  const [preset, setPreset] = useState<FilterPreset>("today");
  const [customFrom, setCustomFrom] = useState("");
  const [customTo, setCustomTo] = useState("");
  const range = useDateRange(preset, customFrom, customTo);
  const expenses = useExpensesQuery(range);
  const voidExpense = useVoidExpenseMutation();

  return (
    <div className="rounded-lg border border-soft-sage bg-white shadow-sm p-4">
      <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-neutral-500">Expense History</h2>
      <FilterBar preset={preset} setPreset={setPreset} customFrom={customFrom} setCustomFrom={setCustomFrom} customTo={customTo} setCustomTo={setCustomTo} />

      {expenses.isLoading && <p className="text-sm text-neutral-500">Loading...</p>}
      {expenses.data && expenses.data.length === 0 && <p className="text-sm text-neutral-500">No expenses in this range.</p>}
      {expenses.data && expenses.data.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-soft-sage text-xs uppercase tracking-wide text-neutral-500">
                <th className="py-2 pr-3">Date</th>
                <th className="py-2 pr-3">Amount</th>
                <th className="py-2 pr-3">Category</th>
                <th className="py-2 pr-3">Reason</th>
                <th className="py-2 pr-3">Payment</th>
                <th className="py-2 pr-3">Recorded By</th>
                <th className="py-2"></th>
              </tr>
            </thead>
            <tbody>
              {expenses.data.map((e) => (
                <tr key={e.id} className={`border-b border-soft-sage/50 ${e.voidedAt ? "opacity-50" : ""}`}>
                  <td className="py-2 pr-3 text-neutral-500">{new Date(e.createdAt).toLocaleString()}</td>
                  <td className={`py-2 pr-3 ${e.voidedAt ? "line-through" : "text-neutral-800"}`}>{formatMoney(e.amount)}</td>
                  <td className="py-2 pr-3">{e.categoryName}</td>
                  <td className="py-2 pr-3">{e.description}</td>
                  <td className="py-2 pr-3">{e.paymentMethod}</td>
                  <td className="py-2 pr-3">{e.recordedByName}</td>
                  <td className="py-2">
                    {e.voidedAt ? (
                      <span className="text-xs text-neutral-400">Voided: {e.voidReason}</span>
                    ) : (
                      <VoidRowAction
                        isPending={voidExpense.isPending}
                        onVoid={(reason) => voidExpense.mutate({ id: e.id, input: { reason } })}
                      />
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function WithdrawalHistory() {
  const [preset, setPreset] = useState<FilterPreset>("today");
  const [customFrom, setCustomFrom] = useState("");
  const [customTo, setCustomTo] = useState("");
  const range = useDateRange(preset, customFrom, customTo);
  const withdrawals = useWithdrawalsQuery(range);
  const voidWithdrawal = useVoidWithdrawalMutation();

  return (
    <div className="mt-6 rounded-lg border border-soft-sage bg-white shadow-sm p-4">
      <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-neutral-500">Withdrawal History</h2>
      <FilterBar preset={preset} setPreset={setPreset} customFrom={customFrom} setCustomFrom={setCustomFrom} customTo={customTo} setCustomTo={setCustomTo} />

      {withdrawals.isLoading && <p className="text-sm text-neutral-500">Loading...</p>}
      {withdrawals.data && withdrawals.data.length === 0 && <p className="text-sm text-neutral-500">No withdrawals in this range.</p>}
      {withdrawals.data && withdrawals.data.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-soft-sage text-xs uppercase tracking-wide text-neutral-500">
                <th className="py-2 pr-3">Date</th>
                <th className="py-2 pr-3">Amount</th>
                <th className="py-2 pr-3">Taken From</th>
                <th className="py-2 pr-3">Reason</th>
                <th className="py-2 pr-3">Recorded By</th>
                <th className="py-2"></th>
              </tr>
            </thead>
            <tbody>
              {withdrawals.data.map((w) => (
                <tr key={w.id} className={`border-b border-soft-sage/50 ${w.voidedAt ? "opacity-50" : ""}`}>
                  <td className="py-2 pr-3 text-neutral-500">{new Date(w.createdAt).toLocaleString()}</td>
                  <td className={`py-2 pr-3 ${w.voidedAt ? "line-through" : "text-neutral-800"}`}>{formatMoney(w.amount)}</td>
                  <td className="py-2 pr-3">{w.paymentMethod}</td>
                  <td className="py-2 pr-3">{w.reason}</td>
                  <td className="py-2 pr-3">{w.recordedByName}</td>
                  <td className="py-2">
                    {w.voidedAt ? (
                      <span className="text-xs text-neutral-400">Voided: {w.voidReason}</span>
                    ) : (
                      <VoidRowAction
                        isPending={voidWithdrawal.isPending}
                        onVoid={(reason) => voidWithdrawal.mutate({ id: w.id, input: { reason } })}
                      />
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function ExpensesPage() {
  usePageHeader(<h1 className="text-base font-semibold text-neutral-800">Expenses &amp; Cash</h1>);
  return (
    <PageContainer>
      <div className="mb-6 grid grid-cols-1 gap-4 lg:grid-cols-2">
        <AddExpenseForm />
        <AddWithdrawalForm />
      </div>
      <ExpenseHistory />
      <WithdrawalHistory />
    </PageContainer>
  );
}
