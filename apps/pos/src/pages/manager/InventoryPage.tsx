import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type {
  AnyInventoryTxType,
  InventoryCategoryDto,
  InventoryItemDto,
  InventoryTxType,
} from "@bit-bladi/types";
import { hasPermission } from "@bit-bladi/types";
import { Button } from "@bit-bladi/ui";
import { PageContainer } from "../../components/PageContainer";
import { useAuth } from "../../lib/AuthContext";
import { UnitPicker } from "../../components/UnitPicker";
import { usePageHeader } from "../../lib/PageHeaderContext";
import { useSocket } from "../../lib/useSocket";
import { ApiError } from "../../lib/apiClient";
import {
  useCreateInventoryCategoryMutation,
  useCreateInventoryItemMutation,
  useInventoryCategoriesQuery,
  useInventoryItemsQuery,
  useInventoryTransactionsQuery,
  useMergeInventoryItemMutation,
  useRecordInventoryTransactionMutation,
  useDeleteInventoryItemMutation,
  useUpdateInventoryItemMutation,
} from "../../lib/managerQueries";

/** The four a manager can record by hand — the two sale-driven types are system-only, see SALE_TX_LABELS. */
const TX_TYPES: { value: InventoryTxType; label: string }[] = [
  { value: "STOCK_IN", label: "Stock in (delivery)" },
  { value: "STOCK_OUT", label: "Stock out (used)" },
  { value: "ADJUSTMENT", label: "Count adjustment" },
  { value: "WASTAGE", label: "Wastage" },
];

const TX_LABELS: Record<AnyInventoryTxType, string> = {
  STOCK_IN: "Stock in (delivery)",
  STOCK_OUT: "Stock out (used)",
  ADJUSTMENT: "Count adjustment",
  WASTAGE: "Wastage",
  SALE: "Sold (order)",
  SALE_REVERSED: "Returned (cancelled)",
};

/** Groups items that have no category (legacy data, or created before this feature) — never a real InventoryCategory row. */
const UNCATEGORIZED_ID = "__uncategorized__";

function AddItemForm({ categories }: { categories: InventoryCategoryDto[] }) {
  const createItem = useCreateInventoryItemMutation();
  const [name, setName] = useState("");
  const [unit, setUnit] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [lowStockThreshold, setLowStockThreshold] = useState("0");

  function handleSubmit() {
    if (!name.trim() || !unit.trim() || !categoryId) return;
    createItem.mutate(
      { name: name.trim(), unit: unit.trim(), categoryId, lowStockThreshold: Number(lowStockThreshold) || 0 },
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
        <select
          value={categoryId}
          onChange={(e) => setCategoryId(e.target.value)}
          className="min-h-11 w-56 rounded-lg border border-soft-sage bg-white px-3 py-2"
        >
          <option value="">Select category...</option>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <UnitPicker value={unit} onChange={setUnit} />
        <input
          type="number"
          // Stock is not always whole: half a chicken, 0.25 kg of beef. The
          // browser default (step=1) marks those invalid and makes the
          // spinner jump by one, so every quantity field here takes "any".
          step="any"
          min="0"
          placeholder="Low-stock alert at"
          value={lowStockThreshold}
          onChange={(e) => setLowStockThreshold(e.target.value)}
          className="min-h-11 w-44 rounded-lg border border-soft-sage px-3 py-2"
        />
        <Button
          variant="primary"
          onClick={handleSubmit}
          disabled={!name.trim() || !unit.trim() || !categoryId || createItem.isPending}
        >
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

/** Inline "add a stock category" control — collapsed to a link until opened, matching AddItemForm's tone but kept out of the way since this is a rare action. */
function AddCategoryControl() {
  const createCategory = useCreateInventoryCategoryMutation();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");

  if (!open) {
    return (
      <button className="mb-3 text-xs font-medium text-sage-green underline" onClick={() => setOpen(true)}>
        + Add stock category
      </button>
    );
  }

  return (
    <div className="mb-3 flex flex-wrap items-center gap-2">
      <input
        placeholder="New category name (e.g. Bakery)"
        value={name}
        onChange={(e) => setName(e.target.value)}
        className="min-h-9 flex-1 rounded-lg border border-soft-sage px-3 py-1.5 text-sm"
        autoFocus
      />
      <button
        className="text-sm font-medium text-sage-green disabled:opacity-40"
        disabled={!name.trim() || createCategory.isPending}
        onClick={() =>
          createCategory.mutate({ name: name.trim() }, { onSuccess: () => { setName(""); setOpen(false); } })
        }
      >
        {createCategory.isPending ? "Adding..." : "Add"}
      </button>
      <button className="text-sm text-neutral-500" onClick={() => { setOpen(false); setName(""); }}>
        Cancel
      </button>
      {createCategory.isError && (
        <p className="w-full text-xs text-red-600" role="alert">
          {createCategory.error instanceof ApiError ? createCategory.error.message : "Couldn't add that category."}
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
          step="any"
          min="0"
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

/** Inline "move to a different category" control on each item's row — collapsed to a link until opened. */
function ChangeCategoryControl({ item, categories }: { item: InventoryItemDto; categories: InventoryCategoryDto[] }) {
  const updateItem = useUpdateInventoryItemMutation();
  const [open, setOpen] = useState(false);
  const [categoryId, setCategoryId] = useState(item.categoryId ?? "");

  if (!open) {
    return (
      <button className="text-xs font-medium text-neutral-500 underline" onClick={() => setOpen(true)}>
        Change category
      </button>
    );
  }

  return (
    <span className="inline-flex items-center gap-1.5">
      <select
        value={categoryId}
        onChange={(e) => setCategoryId(e.target.value)}
        className="min-h-8 rounded border border-soft-sage bg-white px-1.5 text-xs"
        autoFocus
      >
        <option value="" disabled>
          Select category...
        </option>
        {categories.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </select>
      <button
        className="text-xs font-medium text-sage-green disabled:opacity-40"
        disabled={!categoryId || categoryId === item.categoryId || updateItem.isPending}
        onClick={() => updateItem.mutate({ id: item.id, input: { categoryId } }, { onSuccess: () => setOpen(false) })}
      >
        Save
      </button>
      <button className="text-xs text-neutral-500" onClick={() => setOpen(false)}>
        Cancel
      </button>
    </span>
  );
}

/**
 * Folds this item into another one, for the duplicate pairs a restaurant
 * accumulates by typing the same thing twice ("Rice" and "rice"). The
 * survivor's list is filtered to items counted in the same unit, because
 * the API refuses any other merge — better to not offer it than to explain
 * the refusal afterwards.
 */
function MergeItemControl({ item, allItems }: { item: InventoryItemDto; allItems: InventoryItemDto[] }) {
  const mergeItem = useMergeInventoryItemMutation();
  const [open, setOpen] = useState(false);
  const [intoId, setIntoId] = useState("");

  const candidates = allItems.filter(
    (other) =>
      other.id !== item.id && other.isActive && other.unit.trim().toLowerCase() === item.unit.trim().toLowerCase()
  );

  if (!open) {
    return (
      <button className="text-xs font-medium text-neutral-500 underline" onClick={() => setOpen(true)}>
        Merge into...
      </button>
    );
  }

  const chosen = candidates.find((c) => c.id === intoId);

  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <select
        value={intoId}
        onChange={(e) => setIntoId(e.target.value)}
        className="min-h-8 rounded border border-soft-sage bg-white px-1.5 text-xs"
        autoFocus
      >
        <option value="">Keep which item?</option>
        {candidates.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name} ({c.quantityOnHand} {c.unit})
          </option>
        ))}
      </select>
      {chosen && (
        <span className="text-[11px] text-neutral-500">
          {chosen.name} becomes {Number(chosen.quantityOnHand) + Number(item.quantityOnHand)} {chosen.unit}; {item.name}{" "}
          is deactivated.
        </span>
      )}
      <button
        className="text-xs font-medium text-sage-green disabled:opacity-40"
        disabled={!intoId || mergeItem.isPending}
        onClick={() =>
          mergeItem.mutate({ id: item.id, intoId }, { onSuccess: () => { setOpen(false); setIntoId(""); } })
        }
      >
        {mergeItem.isPending ? "Merging..." : "Merge"}
      </button>
      <button className="text-xs text-neutral-500" onClick={() => setOpen(false)}>
        Cancel
      </button>
      {candidates.length === 0 && (
        <span className="text-[11px] text-neutral-500">
          Nothing else is counted in {item.unit} — give them the same unit first.
        </span>
      )}
      {mergeItem.isError && (
        <span className="text-[11px] text-red-600" role="alert">
          {mergeItem.error instanceof ApiError ? mergeItem.error.message : "Couldn't merge those items."}
        </span>
      )}
    </span>
  );
}

/**
 * Renames a stock item and/or changes the unit it is counted in — the
 * controls a manager needs when the kitchen's actual preparation turns out
 * to be different from how the item was first entered. Kisra is the case
 * that prompted it: entered as flour by the kg, actually sold as pieces.
 *
 * It deliberately does NOT convert the quantity on hand. There is no
 * honest conversion — how many pieces 25 kg of flour makes is something
 * only the kitchen knows, and guessing would silently rewrite a physical
 * count. The number stays exactly as it was, the warning says so, and the
 * correction is the ordinary "Record movement → Adjustment" the manager
 * already uses for a recount.
 */
function EditItemDetailsControl({ item }: { item: InventoryItemDto }) {
  const updateItem = useUpdateInventoryItemMutation();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(item.name);
  const [unit, setUnit] = useState(item.unit);

  if (!open) {
    return (
      <button
        className="text-xs font-medium text-neutral-500 underline"
        onClick={() => {
          setName(item.name);
          setUnit(item.unit);
          setOpen(true);
        }}
      >
        Rename / change unit
      </button>
    );
  }

  const unitChanged = unit.trim() !== "" && unit.trim() !== item.unit;
  const nameChanged = name.trim() !== "" && name.trim() !== item.name;

  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <input
        value={name}
        onChange={(e) => setName(e.target.value)}
        aria-label="Stock item name"
        className="min-h-8 w-40 rounded border border-soft-sage bg-white px-1.5 text-xs"
        autoFocus
      />
      <UnitPicker
        value={unit}
        onChange={setUnit}
        selectClassName="min-h-8 w-28 rounded border border-soft-sage bg-white px-1 text-xs"
        inputClassName="min-h-8 w-20 rounded border border-soft-sage px-1 text-xs"
      />
      <button
        className="text-xs font-medium text-sage-green disabled:opacity-40"
        disabled={(!nameChanged && !unitChanged) || !name.trim() || !unit.trim() || updateItem.isPending}
        onClick={() =>
          updateItem.mutate(
            {
              id: item.id,
              input: {
                ...(nameChanged ? { name: name.trim() } : {}),
                ...(unitChanged ? { unit: unit.trim() } : {}),
              },
            },
            { onSuccess: () => setOpen(false) }
          )
        }
      >
        {updateItem.isPending ? "Saving..." : "Save"}
      </button>
      <button className="text-xs text-neutral-500" onClick={() => setOpen(false)}>
        Cancel
      </button>
      {unitChanged && (
        <span className="basis-full text-[11px] leading-tight text-amber-800">
          {item.quantityOnHand} {item.unit} stays {item.quantityOnHand} {unit.trim()} — the count is not converted.
          Use Record movement → Adjustment afterwards if the real figure is different.
          {item.usedInRecipeCount > 0 && (
            <>
              {" "}
              {item.usedInRecipeCount} dish recipe{item.usedInRecipeCount === 1 ? "" : "s"} keep their numbers too, now
              read in {unit.trim()} — check them on Menu Management.
            </>
          )}
        </span>
      )}
      {updateItem.isError && (
        <span className="basis-full text-[11px] text-red-600" role="alert">
          {updateItem.error instanceof ApiError ? updateItem.error.message : "Couldn't save that change."}
        </span>
      )}
    </span>
  );
}

function ItemRow({
  item,
  categories,
  allItems,
}: {
  item: InventoryItemDto;
  categories: InventoryCategoryDto[];
  allItems: InventoryItemDto[];
}) {
  const updateItem = useUpdateInventoryItemMutation();
  const { user } = useAuth();
  // Owner-only, matching ROLE_PERMISSIONS.DELETE_INVENTORY_ITEM — the
  // server enforces it regardless; hiding it keeps an irreversible action
  // out of a manager's reach rather than letting them find it via a 403.
  const canDeletePermanently = hasPermission(user?.role, "DELETE_INVENTORY_ITEM");
  // Neither sales nor manual movements can take stock below zero any more;
  // a negative figure can only be left over from before that rule, and
  // means the count is wrong and needs a recount.
  const isNegative = Number(item.quantityOnHand) < 0;

  return (
    <div className="border-b border-soft-sage/60 py-3 last:border-0">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="font-medium text-neutral-800">{item.name}</span>
            {item.isOutOfStock && (
              // Every dish drawing on this shows OUT OF STOCK to waiters until stock is recorded.
              <span className="rounded-full bg-red-600 px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide text-white">
                Out of stock
              </span>
            )}
            {isNegative && (
              <span className="rounded-full bg-red-100 px-2 py-0.5 text-[11px] font-semibold text-red-700">
                Below zero — recount
              </span>
            )}
            {item.isLowStock && !item.isOutOfStock && (
              <span className="rounded-full bg-blush px-2 py-0.5 text-[11px] font-semibold text-burgundy">Low stock</span>
            )}
            {!item.isOutOfStock && item.isActive && (
              <span className="text-[11px] font-semibold text-emerald-700">Available</span>
            )}
            {!item.isActive && (
              <span className="rounded-full bg-neutral-200 px-2 py-0.5 text-[11px] font-semibold text-neutral-600">
                Deactivated
              </span>
            )}
          </div>
          <div className="text-sm text-neutral-500">
            <span className={isNegative ? "font-semibold text-red-700" : undefined}>
              {item.quantityOnHand} {item.unit}
            </span>{" "}
            on hand · alert below {item.lowStockThreshold} {item.unit}
            {item.usedInRecipeCount > 0 && (
              <>
                {" · "}
                <span className="text-neutral-600">
                  used by {item.usedInRecipeCount} dish{item.usedInRecipeCount === 1 ? "" : "es"}
                </span>
              </>
            )}
          </div>
        </div>
        <button
          className="shrink-0 text-xs font-medium text-neutral-500 underline"
          onClick={() => updateItem.mutate({ id: item.id, input: { isActive: !item.isActive } })}
        >
          {item.isActive ? "Deactivate" : "Reactivate"}
        </button>
      </div>
      {item.isActive && (
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <RecordTransactionControl item={item} />
          <EditItemDetailsControl item={item} />
          <ChangeCategoryControl item={item} categories={categories} />
          <MergeItemControl item={item} allItems={allItems} />
          {canDeletePermanently && <DeleteItemControl item={item} />}
        </div>
      )}
      {/* A deactivated item is the usual resting place for something no
          longer stocked — but the owner can still remove it for good. */}
      {!item.isActive && canDeletePermanently && (
        <div className="mt-2">
          <DeleteItemControl item={item} />
        </div>
      )}
      {updateItem.isError && (
        <p className="mt-1 text-xs text-red-600" role="alert">
          {updateItem.error instanceof ApiError ? updateItem.error.message : "Couldn't update that item."}
        </p>
      )}
    </div>
  );
}

/**
 * Permanently deleting a stock item (§ Delete stock item, 2026-09-19) —
 * owner-only, and the one action on this page that cannot be undone, so it
 * sits behind an explicit two-step confirmation that spells out what goes.
 *
 * Deliberately not offered to a manager: they keep every reversible action
 * (record movement, rename, re-categorise, merge, deactivate), and the
 * server enforces the same rule regardless of what this renders.
 */
function DeleteItemControl({ item }: { item: InventoryItemDto }) {
  const deleteItem = useDeleteInventoryItemMutation();
  const [confirming, setConfirming] = useState(false);

  if (!confirming) {
    return (
      <button className="text-xs font-medium text-red-600 underline" onClick={() => setConfirming(true)}>
        Delete permanently
      </button>
    );
  }

  return (
    <div className="w-full rounded-lg border border-red-300 bg-red-50 p-3">
      <p className="mb-1 text-sm font-semibold text-red-800">Delete permanently?</p>
      <p className="mb-1 text-xs text-red-800">
        This will permanently remove <span className="font-semibold">{item.name}</span> and its related
        recipe/history references. This cannot be undone.
      </p>
      <p className="mb-3 text-xs text-neutral-600">
        Past orders, bills, receipts and sales reports are not affected — they keep their own record of what
        was sold. What is lost is this item&rsquo;s stock movement history.
      </p>
      <div className="flex items-center gap-3">
        <Button
          variant="danger"
          disabled={deleteItem.isPending}
          onClick={() => deleteItem.mutate(item.id, { onSuccess: () => setConfirming(false) })}
        >
          {deleteItem.isPending ? "Deleting..." : "Yes, delete permanently"}
        </Button>
        <button
          className="text-xs text-neutral-600 underline"
          disabled={deleteItem.isPending}
          onClick={() => setConfirming(false)}
        >
          Cancel
        </button>
      </div>
      {deleteItem.isError && (
        <p className="mt-2 text-xs font-medium text-red-700" role="alert">
          {deleteItem.error instanceof ApiError ? deleteItem.error.message : "Couldn't delete that item."}
        </p>
      )}
    </div>
  );
}

/** One collapsible category section — headline shows item count and how many are low on stock so a manager can scan the page without opening every section. */
function CategorySection({
  title,
  items,
  categories,
  allItems,
  expanded,
  onToggle,
}: {
  title: string;
  items: InventoryItemDto[];
  categories: InventoryCategoryDto[];
  /** Every stock item, not just this section's — a merge target can live in any category. */
  allItems: InventoryItemDto[];
  expanded: boolean;
  onToggle: () => void;
}) {
  const lowStockCount = items.filter((i) => i.isLowStock).length;

  return (
    <div className="mb-4 rounded-lg border border-soft-sage bg-white shadow-sm">
      <button
        type="button"
        onClick={onToggle}
        className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left"
      >
        <span className="flex items-center gap-2">
          <span className="text-sm font-semibold uppercase tracking-wide text-neutral-700">{title}</span>
          <span className="rounded-full bg-soft-sage/40 px-2 py-0.5 text-[11px] font-medium text-neutral-600">
            {items.length}
          </span>
          {lowStockCount > 0 && (
            <span className="rounded-full bg-blush px-2 py-0.5 text-[11px] font-semibold text-burgundy">
              {lowStockCount} low
            </span>
          )}
        </span>
        <span className="text-neutral-400">{expanded ? "▲" : "▼"}</span>
      </button>
      {expanded && (
        <div className="border-t border-soft-sage/60 px-4">
          {items.length === 0 ? (
            <p className="py-3 text-sm text-neutral-500">No items in this category yet.</p>
          ) : (
            items.map((item) => (
              <ItemRow key={item.id} item={item} categories={categories} allItems={allItems} />
            ))
          )}
        </div>
      )}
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
                <th className="py-2 pr-3">Source</th>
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
                  <td className="py-1.5 pr-3">{TX_LABELS[tx.type] ?? tx.type}</td>
                  <td className="py-1.5 pr-3">{tx.quantity}</td>
                  <td className="py-1.5 pr-3 text-neutral-500">
                    {tx.orderNumber !== null ? `Order #${tx.orderNumber}` : "Manual"}
                  </td>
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
  const categories = useInventoryCategoriesQuery();
  // Deactivated items are hidden by default — they are not part of the
  // day's work — but they must be REACHABLE. A dish whose recipe points at
  // a deactivated stock item tells the manager to "reactivate it on the
  // Stock page", and merging into one tells them the same; with no way to
  // see it here, both were dead ends.
  const [showDeactivated, setShowDeactivated] = useState(false);
  // Always fetched, filtered below: one request either way, and the count
  // beside the toggle stays truthful instead of reading zero because the
  // very rows it counts were excluded from the response.
  const items = useInventoryItemsQuery(true);
  // Waiters send orders that silently move stock on this screen, so it has
  // to update on its own. The socket is the fast path; the query's own
  // polling (see useInventoryItemsQuery) is the fallback when it's down —
  // same convention every other live screen in this app uses.
  const socket = useSocket();
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!socket) return;
    const refresh = () => queryClient.invalidateQueries({ queryKey: ["inventory"] });
    socket.on("inventory.updated", refresh);
    return () => {
      socket.off("inventory.updated", refresh);
    };
  }, [socket, queryClient]);
  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("");
  // Undefined = not yet touched by the manager, so every section defaults
  // to expanded (matches the pre-category page, which showed everything).
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  const categoryList = categories.data ?? [];

  const filteredItems = useMemo(() => {
    const query = search.trim().toLowerCase();
    return (items.data ?? []).filter((item) => {
      if (!showDeactivated && !item.isActive) return false;
      if (query && !item.name.toLowerCase().includes(query)) return false;
      if (categoryFilter && (item.categoryId ?? UNCATEGORIZED_ID) !== categoryFilter) return false;
      return true;
    });
  }, [items.data, search, categoryFilter, showDeactivated]);

  const deactivatedCount = (items.data ?? []).filter((i) => !i.isActive).length;

  const groups = useMemo(() => {
    const byCategory = new Map<string, InventoryItemDto[]>();
    for (const item of filteredItems) {
      const key = item.categoryId ?? UNCATEGORIZED_ID;
      const list = byCategory.get(key);
      if (list) list.push(item);
      else byCategory.set(key, [item]);
    }

    const sections = categoryList.map((c) => ({ id: c.id, title: c.name, items: byCategory.get(c.id) ?? [] }));
    const uncategorized = byCategory.get(UNCATEGORIZED_ID) ?? [];
    if (uncategorized.length > 0) {
      sections.push({ id: UNCATEGORIZED_ID, title: "Uncategorized", items: uncategorized });
    }
    // Hide empty categories only while a search/category filter is active —
    // otherwise a manager would lose sight of categories they haven't
    // stocked yet, which defeats the point of showing the taxonomy.
    return search.trim() || categoryFilter ? sections.filter((s) => s.items.length > 0) : sections;
  }, [filteredItems, categoryList, search, categoryFilter]);

  return (
    <PageContainer wide>
      <AddItemForm categories={categoryList} />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <input
          placeholder="Search stock items..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="min-h-10 flex-1 rounded-lg border border-soft-sage px-3 py-2 text-sm"
        />
        <label className="flex min-h-10 items-center gap-2 rounded-lg border border-soft-sage bg-white px-3 text-sm text-neutral-700">
          <input
            type="checkbox"
            checked={showDeactivated}
            onChange={(e) => setShowDeactivated(e.target.checked)}
            className="h-4 w-4"
          />
          Show deactivated
          {!showDeactivated && deactivatedCount > 0 && (
            <span className="rounded-full bg-neutral-200 px-1.5 text-[11px] font-semibold text-neutral-600">
              {deactivatedCount}
            </span>
          )}
        </label>
        <select
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value)}
          className="min-h-10 w-56 rounded-lg border border-soft-sage bg-white px-3 py-2 text-sm"
        >
          <option value="">All categories</option>
          {categoryList.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </div>

      <AddCategoryControl />

      {(items.isLoading || categories.isLoading) && <p className="text-sm text-neutral-500">Loading...</p>}
      {(items.isError || categories.isError) && (
        <p className="mb-4 rounded-lg bg-red-50 p-3 text-sm text-red-700" role="alert">
          Couldn't load inventory.
        </p>
      )}
      {items.data && items.data.length === 0 && (
        <p className="mb-4 text-sm text-neutral-500">No stock items yet — add one above.</p>
      )}
      {items.data && items.data.length > 0 && groups.length === 0 && (
        <p className="mb-4 text-sm text-neutral-500">No stock items match that search.</p>
      )}

      {groups.map((group) => (
        <CategorySection
          key={group.id}
          title={group.title}
          items={group.items}
          categories={categoryList}
          allItems={items.data ?? []}
          expanded={collapsed[group.id] !== true}
          onToggle={() => setCollapsed((prev) => ({ ...prev, [group.id]: prev[group.id] !== true }))}
        />
      ))}

      <RecentTransactions />
    </PageContainer>
  );
}
