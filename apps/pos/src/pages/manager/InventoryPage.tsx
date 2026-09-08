import { useState } from "react";
import type { InventoryItemDto, InventoryTxType } from "@bit-bladi/types";
import { Button } from "@bit-bladi/ui";
import { PageContainer } from "../../components/PageContainer";
import { usePageHeader } from "../../lib/PageHeaderContext";
import { ApiError } from "../../lib/apiClient";
import {
  useCreateInventoryItemMutation,
  useInventoryItemsQuery,
  useInventoryTransactionsQuery,
  useRecordInventoryTransactionMutation,
  useUpdateInventoryItemMutation,
} from "../../lib/managerQueries";

const TX_TYPES: { value: InventoryTxType; label: string }[] = [
  { value: "STOCK_IN", label: "Stock in (delivery)" },
  { value: "STOCK_OUT", label: "Stock out (used)" },
  { value: "ADJUSTMENT", label: "Count adjustment" },
  { value: "WASTAGE", label: "Wastage" },
];

function AddItemForm() {
  const createItem = useCreateInventoryItemMutation();
  const [name, setName] = useState("");
  const [unit, setUnit] = useState("");
  const [lowStockThreshold, setLowStockThreshold] = useState("0");

  function handleSubmit() {
    if (!name.trim() || !unit.trim()) return;
    createItem.mutate(
      { name: name.trim(), unit: unit.trim(), lowStockThreshold: Number(lowStockThreshold) || 0 },
      { onSuccess: () => { setName(""); setUnit(""); setLowStockThreshold("0"); } }
    );
  }

  return (
    <div className="mb-6 rounded-lg border border-soft-sage bg-white shadow-sm p-4">
      <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-neutral-500">Add stock item</h2>
      <div className="flex flex-wrap gap-2">
        <input
          placeholder="Item name (e.g. Rice)"
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="min-h-11 flex-1 rounded-lg border border-soft-sage px-3 py-2"
        />
        <input
          placeholder="Unit (e.g. kg, litres, pcs)"
          value={unit}
          onChange={(e) => setUnit(e.target.value)}
          className="min-h-11 w-40 rounded-lg border border-soft-sage px-3 py-2"
        />
        <input
          type="number"
          placeholder="Low-stock alert at"
          value={lowStockThreshold}
          onChange={(e) => setLowStockThreshold(e.target.value)}
          className="min-h-11 w-44 rounded-lg border border-soft-sage px-3 py-2"
        />
        <Button variant="primary" onClick={handleSubmit} disabled={!name.trim() || !unit.trim() || createItem.isPending}>
          {createItem.isPending ? "Adding..." : "Add item"}
        </Button>
      </div>
      {createItem.isError && (
        <p className="mt-2 text-sm text-red-700" role="alert">
          {createItem.error instanceof ApiError ? createItem.error.message : "Couldn't add the item."}
        </p>
      )}
    </div>
  );
}

/** Inline "record a stock movement" control on each item's row — expands to type/quantity/note when opened. */
function RecordTransactionControl({ item }: { item: InventoryItemDto }) {
  const record = useRecordInventoryTransactionMutation();
  const [open, setOpen] = useState(false);
  const [type, setType] = useState<InventoryTxType>("STOCK_IN");
  const [quantity, setQuantity] = useState("");
  const [direction, setDirection] = useState<"INCREASE" | "DECREASE">("INCREASE");
  const [note, setNote] = useState("");

  if (!open) {
    return (
      <button className="text-xs font-medium text-sage-green underline" onClick={() => setOpen(true)}>
        Record movement
      </button>
    );
  }

  function reset() {
    setQuantity("");
    setNote("");
    setOpen(false);
  }

  return (
    <div className="mt-2 rounded-md border border-soft-sage bg-soft-sage/10 p-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <select
          value={type}
          onChange={(e) => setType(e.target.value as InventoryTxType)}
          className="min-h-9 rounded border border-soft-sage bg-white px-1.5 text-xs"
        >
          {TX_TYPES.map((t) => (
            <option key={t.value} value={t.value}>
              {t.label}
            </option>
          ))}
        </select>
        {type === "ADJUSTMENT" && (
          <select
            value={direction}
            onChange={(e) => setDirection(e.target.value as "INCREASE" | "DECREASE")}
            className="min-h-9 rounded border border-soft-sage bg-white px-1.5 text-xs"
          >
            <option value="INCREASE">Higher than shown</option>
            <option value="DECREASE">Lower than shown</option>
          </select>
        )}
        <input
          type="number"
          placeholder={`Qty (${item.unit})`}
          value={quantity}
          onChange={(e) => setQuantity(e.target.value)}
          className="min-h-9 w-24 rounded border border-soft-sage bg-white px-1.5 text-xs"
        />
        <input
          placeholder="Note (optional)"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          className="min-h-9 flex-1 rounded border border-soft-sage bg-white px-1.5 text-xs"
        />
        <button
          className="text-xs font-medium text-sage-green disabled:opacity-40"
          disabled={!quantity || Number(quantity) <= 0 || record.isPending}
          onClick={() =>
            record.mutate(
              {
                itemId: item.id,
                input: { type, quantity: Number(quantity), note: note.trim() || undefined, direction },
              },
              { onSuccess: reset }
            )
          }
        >
          {record.isPending ? "Saving..." : "Confirm"}
        </button>
        <button className="text-xs text-neutral-500" onClick={reset} disabled={record.isPending}>
          Cancel
        </button>
      </div>
      {record.isError && (
        <p className="mt-1 text-xs text-red-600" role="alert">
          {record.error instanceof ApiError ? record.error.message : "Couldn't record that movement."}
        </p>
      )}
    </div>
  );
}

function ItemRow({ item }: { item: InventoryItemDto }) {
  const updateItem = useUpdateInventoryItemMutation();

  return (
    <div className="border-b border-soft-sage/60 py-3 last:border-0">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="font-medium text-neutral-800">{item.name}</span>
            {item.isLowStock && (
              <span className="rounded-full bg-blush px-2 py-0.5 text-[11px] font-semibold text-burgundy">Low stock</span>
            )}
            {!item.isActive && (
              <span className="rounded-full bg-neutral-200 px-2 py-0.5 text-[11px] font-semibold text-neutral-600">
                Deactivated
              </span>
            )}
          </div>
          <div className="text-sm text-neutral-500">
            {item.quantityOnHand} {item.unit} on hand · alert below {item.lowStockThreshold} {item.unit}
          </div>
        </div>
        <button
          className="shrink-0 text-xs font-medium text-neutral-500 underline"
          onClick={() => updateItem.mutate({ id: item.id, input: { isActive: !item.isActive } })}
        >
          {item.isActive ? "Deactivate" : "Reactivate"}
        </button>
      </div>
      {item.isActive && <RecordTransactionControl item={item} />}
    </div>
  );
}

function RecentTransactions() {
  const transactions = useInventoryTransactionsQuery({});

  return (
    <div className="rounded-lg border border-soft-sage bg-white shadow-sm p-4">
      <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-neutral-500">Recent stock movements</h2>
      {transactions.isLoading && <p className="text-sm text-neutral-500">Loading...</p>}
      {transactions.data && transactions.data.length === 0 && (
        <p className="text-sm text-neutral-500">No stock movements recorded yet.</p>
      )}
      {transactions.data && transactions.data.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-soft-sage text-xs uppercase tracking-wide text-neutral-500">
                <th className="py-2 pr-3">Date</th>
                <th className="py-2 pr-3">Item</th>
                <th className="py-2 pr-3">Type</th>
                <th className="py-2 pr-3">Qty</th>
                <th className="py-2 pr-3">Note</th>
                <th className="py-2">By</th>
              </tr>
            </thead>
            <tbody>
              {transactions.data.slice(0, 50).map((tx) => (
                <tr key={tx.id} className="border-b border-soft-sage/40 last:border-0">
                  <td className="py-1.5 pr-3 whitespace-nowrap text-neutral-500">
                    {new Date(tx.createdAt).toLocaleString()}
                  </td>
                  <td className="py-1.5 pr-3">{tx.inventoryItemName}</td>
                  <td className="py-1.5 pr-3">{TX_TYPES.find((t) => t.value === tx.type)?.label ?? tx.type}</td>
                  <td className="py-1.5 pr-3">{tx.quantity}</td>
                  <td className="py-1.5 pr-3 text-neutral-500">{tx.note ?? "—"}</td>
                  <td className="py-1.5 text-neutral-500">{tx.recordedByName}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function InventoryPage() {
  usePageHeader(<h1 className="text-base font-semibold text-neutral-800">Inventory</h1>);
  const items = useInventoryItemsQuery();

  return (
    <PageContainer wide>
      <AddItemForm />

      <div className="mb-6 rounded-lg border border-soft-sage bg-white shadow-sm p-4">
        <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-neutral-500">Stock items</h2>
        {items.isLoading && <p className="text-sm text-neutral-500">Loading...</p>}
        {items.isError && (
          <p className="rounded-lg bg-red-50 p-3 text-sm text-red-700" role="alert">
            Couldn't load inventory.
          </p>
        )}
        {items.data && items.data.length === 0 && (
          <p className="text-sm text-neutral-500">No stock items yet — add one above.</p>
        )}
        {items.data?.map((item) => <ItemRow key={item.id} item={item} />)}
      </div>

      <RecentTransactions />
    </PageContainer>
  );
}
