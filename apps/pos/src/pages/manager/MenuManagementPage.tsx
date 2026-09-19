import { useRef, useState } from "react";
import { formatMoney, hasPermission } from "@bit-bladi/types";
import type { ManagedCategoryDto, ManagedMenuItemDto, MenuItemDto } from "@bit-bladi/types";
import { Button, StatusBadge } from "@bit-bladi/ui";
import { PageContainer } from "../../components/PageContainer";
import { useAuth } from "../../lib/AuthContext";
import { MenuItemImage } from "../../components/MenuItemImage";
import { UnitPicker } from "../../components/UnitPicker";
import { ApiError } from "../../lib/apiClient";
import { usePageHeader } from "../../lib/PageHeaderContext";
import {
  useCreateCategoryMutation,
  useCreateMenuItemMutation,
  useDeleteMenuItemImageMutation,
  useDeleteMenuItemMutation,
  useInventoryCategoriesQuery,
  useInventoryItemsQuery,
  useCreateInventoryItemMutation,
  useSetMenuItemRecipeMutation,
  useMenuManagementQuery,
  useUpdateMenuItemMutation,
  useUploadMenuItemImageMutation,
} from "../../lib/managerQueries";

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const ACCEPTED_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];

function PlusIcon({ className = "" }: { className?: string }) {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" className={className}>
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

/** Full-width photo area on an existing item's card — click the photo itself to replace it. */
function ItemPhotoControl({ item, categoryName }: { item: MenuItemDto; categoryName: string }) {
  const upload = useUploadMenuItemImageMutation();
  const remove = useDeleteMenuItemImageMutation();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);

  function pickFile() {
    setError(null);
    fileInputRef.current?.click();
  }

  function handleFileSelected(file: File | undefined) {
    if (!file) return;
    if (!ACCEPTED_IMAGE_TYPES.includes(file.type)) {
      setError("Use a JPEG, PNG, or WebP photo.");
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      setError("That photo is too large — 5 MB max.");
      return;
    }
    setError(null);
    upload.mutate({ itemId: item.id, file });
  }

  return (
    <div>
      <button
        type="button"
        onClick={pickFile}
        disabled={upload.isPending}
        className="block aspect-[4/3] w-full overflow-hidden bg-soft-sage/15 disabled:opacity-50"
        title={item.imageUrl ? "Change photo" : "Add a photo"}
      >
        <MenuItemImage
          imageUrl={item.imageUrl}
          categoryName={categoryName}
          alt={item.name}
          className="h-full w-full object-cover"
          iconClassName="h-8 w-8 text-sage-green"
        />
      </button>
      <input
        ref={fileInputRef}
        type="file"
        accept={ACCEPTED_IMAGE_TYPES.join(",")}
        className="hidden"
        onChange={(e) => handleFileSelected(e.target.files?.[0])}
      />
      <div className="flex gap-2 px-3 pt-2 text-[11px]">
        <button type="button" className="text-sage-green underline" onClick={pickFile} disabled={upload.isPending}>
          {upload.isPending ? "Uploading..." : item.imageUrl ? "Change photo" : "Add photo"}
        </button>
        {item.imageUrl && (
          <button
            type="button"
            className="text-neutral-400 underline"
            disabled={remove.isPending}
            onClick={() => remove.mutate(item.id)}
          >
            Remove
          </button>
        )}
      </div>
      {(error || upload.isError) && (
        <p className="px-3 pt-1 text-[11px] text-red-600">
          {error ?? (upload.error instanceof ApiError ? upload.error.message : "Upload failed.")}
        </p>
      )}
    </div>
  );
}

/**
 * Only ever shown on an already-disabled dish (see MenuItemCard below) —
 * the server refuses to delete one still on the menu, and surfacing
 * "Disable" as the precondition keeps the removal a deliberate two-step act.
 *
 * A dish that has been SOLD can be deleted too since 2026-09-19, but only
 * by the owner: its order lines keep their own name and price, so the
 * history stays whole, but the dish row itself does not come back. The
 * confirmation says so plainly rather than making the owner guess whether
 * past receipts are about to change.
 */
function DeleteItemControl({ item }: { item: MenuItemDto }) {
  const deleteItem = useDeleteMenuItemMutation();
  const { user } = useAuth();
  const [confirming, setConfirming] = useState(false);
  const isOwner = hasPermission(user?.role, "DELETE_SOLD_MENU_ITEM");

  if (!confirming) {
    return (
      <button className="text-xs font-medium text-red-600 underline" onClick={() => setConfirming(true)}>
        Delete
      </button>
    );
  }

  return (
    <div className="w-full rounded-lg border border-red-300 bg-red-50 p-3">
      <p className="mb-1 text-sm font-semibold text-red-800">Delete permanently?</p>
      <p className="mb-1 text-xs text-red-800">
        This will permanently remove <span className="font-semibold">{item.name}</span> from the menu. This
        cannot be undone.
      </p>
      <p className="mb-3 text-xs text-neutral-600">
        Past orders, bills, receipts and sales reports keep this dish exactly as it was sold — each line
        stores its own name and price.
        {!isOwner && " A dish that has already been sold can only be deleted by the owner."}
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
          onClick={() => setConfirming(false)}
          disabled={deleteItem.isPending}
        >
          Cancel
        </button>
      </div>
      {deleteItem.isError && (
        <p className="mt-2 text-xs font-medium text-red-700" role="alert">
          {deleteItem.error instanceof ApiError ? deleteItem.error.message : "Couldn't delete this item."}
        </p>
      )}
    </div>
  );
}

interface DraftLine {
  inventoryItemId: string;
  quantityPerSale: string;
}

/**
 * The dish's stock recipe (§ recipe support): which stock items one sale
 * draws down and how much of each. A drink is a single line; Fresh Juice
 * is several. A dish with no lines sells without touching inventory at
 * all, which is what keeps this opt-in per dish.
 */
function RecipeControl({ item }: { item: ManagedMenuItemDto }) {
  const stockItems = useInventoryItemsQuery();
  const setRecipe = useSetMenuItemRecipeMutation();
  const [editing, setEditing] = useState(false);
  const [lines, setLines] = useState<DraftLine[]>(
    item.ingredients.map((i) => ({ inventoryItemId: i.inventoryItemId, quantityPerSale: i.quantityPerSale }))
  );

  if (!editing) {
    return (
      <button
        className="text-left text-[11px] text-neutral-500 underline decoration-dotted"
        onClick={() => {
          setLines(
            item.ingredients.map((i) => ({ inventoryItemId: i.inventoryItemId, quantityPerSale: i.quantityPerSale }))
          );
          setEditing(true);
        }}
      >
        {item.ingredients.length === 0
          ? "Set recipe"
          : item.ingredients
              .map(
                (i) =>
                  // The unit is part of the amount — "Kisra × 2 piece" reads
                  // very differently from "Kisra × 2 kg", and a manager who
                  // has just changed an item's unit needs to see which it is.
                  `${i.inventoryItemName} × ${i.quantityPerSale} ${i.unit}${i.isTracking ? "" : " (off)"}`
              )
              .join(", ")}
      </button>
    );
  }

  const available = stockItems.data ?? [];

  // A deactivated stock item is not in `available`, so a recipe line
  // pointing at one used to render as an empty <select> — no name, no
  // explanation, and `canSave` happily true because the id was still set.
  // Saving then failed on the server for a reason the manager couldn't
  // see. The dead items already on THIS recipe are added to the options so
  // the line says what it is, and can be re-pointed or removed.
  const brokenOnThisRecipe = item.ingredients.filter((i) => !i.isTracking);
  const options = [
    ...available.map((s) => ({ id: s.id, label: `${s.name} (${s.unit})`, deactivated: false })),
    ...brokenOnThisRecipe.map((i) => ({
      id: i.inventoryItemId,
      label: `${i.inventoryItemName} (${i.unit}) — DEACTIVATED`,
      deactivated: true,
    })),
  ];
  const brokenIds = new Set(brokenOnThisRecipe.map((i) => i.inventoryItemId));
  const stillBroken = lines.filter((l) => brokenIds.has(l.inventoryItemId));

  const hasDuplicate = new Set(lines.map((l) => l.inventoryItemId)).size !== lines.length;
  // Blocked here, with the reason on screen, rather than letting the save
  // fail on the server — the manager fixes the line they can see.
  const canSave =
    lines.every((l) => l.inventoryItemId && Number(l.quantityPerSale) > 0) && stillBroken.length === 0;

  return (
    <div className="flex flex-col gap-1.5 rounded-md border border-soft-sage bg-soft-sage/10 p-2">
      <span className="text-[10px] font-semibold uppercase tracking-wide text-neutral-500">
        Uses per one sold
      </span>
      {lines.length > 1 && (
        <span className="text-[10px] leading-tight text-neutral-500">
          Every line is deducted on each sale, and the scarcest one decides how many can be sold.
        </span>
      )}
      {lines.map((line, index) => (
        <div key={index} className="flex items-center gap-1">
          <select
            value={line.inventoryItemId}
            onChange={(e) =>
              setLines((prev) => prev.map((l, i) => (i === index ? { ...l, inventoryItemId: e.target.value } : l)))
            }
            className="min-h-8 min-w-0 flex-1 rounded border border-soft-sage bg-white px-1 text-[11px]"
          >
            <option value="">Choose stock item...</option>
            {options.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
          <input
            type="number"
            min="0"
            step="any"
            value={line.quantityPerSale}
            onChange={(e) =>
              setLines((prev) => prev.map((l, i) => (i === index ? { ...l, quantityPerSale: e.target.value } : l)))
            }
            className="min-h-8 w-14 rounded border border-soft-sage bg-white px-1 text-[11px]"
            aria-label="Amount used per sale"
          />
          {/* The chosen item's own unit, so the number being typed is unambiguous. */}
          <span className="w-12 shrink-0 truncate text-[10px] text-neutral-500">
            {available.find((s) => s.id === line.inventoryItemId)?.unit ??
              brokenOnThisRecipe.find((i) => i.inventoryItemId === line.inventoryItemId)?.unit ??
              ""}
          </span>
          <button
            className="px-1 text-[13px] leading-none text-neutral-400"
            title="Remove this ingredient"
            onClick={() => setLines((prev) => prev.filter((_, i) => i !== index))}
          >
            ×
          </button>
        </div>
      ))}
      <button
        className="self-start text-[11px] font-medium text-sage-green"
        onClick={() => setLines((prev) => [...prev, { inventoryItemId: "", quantityPerSale: "1" }])}
      >
        + Add ingredient
      </button>
      {hasDuplicate && (
        <p className="text-[11px] text-red-600">The same stock item is listed twice — combine those lines.</p>
      )}
      {stillBroken.length > 0 && (
        <p className="text-[11px] leading-tight text-red-600">
          {stillBroken
            .map((l) => brokenOnThisRecipe.find((i) => i.inventoryItemId === l.inventoryItemId)?.inventoryItemName)
            .filter(Boolean)
            .join(", ")}{" "}
          {stillBroken.length === 1 ? "has" : "have"} been deactivated, so {stillBroken.length === 1 ? "it" : "they"}{" "}
          can&apos;t be used in a recipe and nothing is deducted for{" "}
          {stillBroken.length === 1 ? "it" : "them"}. Pick another stock item for that line, or remove it with ×.
        </p>
      )}
      <div className="flex gap-2 border-t border-soft-sage/60 pt-1.5">
        <button
          className="text-[11px] font-medium text-sage-green disabled:opacity-40"
          disabled={!canSave || hasDuplicate || setRecipe.isPending}
          onClick={() =>
            setRecipe.mutate(
              {
                id: item.id,
                input: {
                  ingredients: lines.map((l) => ({
                    inventoryItemId: l.inventoryItemId,
                    quantityPerSale: Number(l.quantityPerSale),
                  })),
                },
              },
              { onSuccess: () => setEditing(false) }
            )
          }
        >
          {setRecipe.isPending ? "Saving..." : "Save recipe"}
        </button>
        <button className="text-[11px] text-neutral-500" onClick={() => setEditing(false)}>
          Cancel
        </button>
      </div>
      {setRecipe.isError && (
        <p className="text-[11px] text-red-600" role="alert">
          {setRecipe.error instanceof ApiError ? setRecipe.error.message : "Couldn't save that recipe."}
        </p>
      )}
    </div>
  );
}

function MenuItemCard({ item, categoryName }: { item: ManagedMenuItemDto; categoryName: string }) {
  const updateItem = useUpdateMenuItemMutation();
  const [editing, setEditing] = useState(false);
  const [price, setPrice] = useState(item.price);
  // Renaming a dish (2026-09-18): the API has always accepted a new name,
  // but this screen never offered one — so a dish typed in wrongly could
  // only be fixed by deleting it, which is itself refused once it has been
  // ordered even once. A misspelled dish was therefore permanent.
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(item.name);

  return (
    <div className="flex flex-col overflow-hidden rounded-xl border border-soft-sage bg-white shadow-sm">
      <ItemPhotoControl item={item} categoryName={categoryName} />
      <div className="flex flex-1 flex-col gap-2 p-3">
        <div className="flex items-start justify-between gap-2">
          {renaming ? (
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  setName(item.name);
                  setRenaming(false);
                }
              }}
              className="min-w-0 flex-1 rounded-md border border-soft-sage px-2 py-1 text-sm"
              autoFocus
            />
          ) : (
            <span className="min-w-0 truncate text-sm font-medium text-neutral-800">{item.name}</span>
          )}
          {!item.isAvailable && <StatusBadge status="Disabled" tone="neutral" />}
          {/* Automatic, from stock — never hides or disables the dish, only stops it being sold. */}
          {item.isOutOfStock && (
            <span className="rounded-full bg-red-600 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white">
              Out of stock
            </span>
          )}
          {!item.isOutOfStock && item.availableQuantity !== null && (
            <span className="text-[11px] font-semibold text-emerald-700">{item.availableQuantity} available</span>
          )}
        </div>

        {/*
          Selling this dish moves no stock. NOT_LINKED is a choice a manager
          may have made deliberately; BROKEN never is — the recipe is there
          but every stock item in it has been deactivated, so it looks linked
          on this very card while deducting nothing.
        */}
        {/*
          BROKEN covers two different situations, and a manager needs to
          know which: a recipe where nothing deducts at all, and one where
          part of it still does while the rest is quietly skipped on every
          sale. The second is the more dangerous, because the dish looks
          like it is being tracked.
        */}
        {item.stockLinkStatus === "BROKEN" &&
          (() => {
            const dead = item.ingredients.filter((i) => !i.isTracking);
            const anyLive = item.ingredients.some((i) => i.isTracking);
            const names = dead.map((i) => i.inventoryItemName).join(", ");
            return (
              <span className="rounded-md bg-red-50 px-2 py-1 text-[11px] font-semibold leading-tight text-red-700">
                {anyLive
                  ? `Under-deducting — ${names} ${dead.length === 1 ? "is" : "are"} deactivated, so that part of the recipe is never taken off stock.`
                  : `Not tracking — ${names} ${dead.length === 1 ? "is" : "are"} deactivated, so selling this moves no stock at all.`}{" "}
                Fix the line below, or reactivate it on the Stock page (tick “Show deactivated” there).
              </span>
            );
          })()}
        {item.stockLinkStatus === "NOT_LINKED" && (
          <span className="rounded-md bg-amber-50 px-2 py-1 text-[11px] font-medium text-amber-800">
            Not linked to stock — sales won't change any count
          </span>
        )}


        <div className="mt-auto flex items-center justify-between gap-2">
          {editing ? (
            <div className="flex items-center gap-1.5">
              <input
                type="number"
                value={price}
                onChange={(e) => setPrice(e.target.value)}
                className="w-20 rounded-md border border-soft-sage px-2 py-1 text-sm"
                autoFocus
              />
              <button
                className="text-xs font-medium text-sage-green underline"
                onClick={() =>
                  updateItem.mutate(
                    { id: item.id, input: { price: Number(price) } },
                    { onSuccess: () => setEditing(false) }
                  )
                }
              >
                Save
              </button>
            </div>
          ) : (
            <button className="text-sm font-semibold text-burgundy underline" onClick={() => setEditing(true)}>
              {formatMoney(item.price)}
            </button>
          )}
          {renaming ? (
            <span className="flex items-center gap-1.5">
              <button
                className="text-xs font-medium text-sage-green underline disabled:text-neutral-300"
                disabled={updateItem.isPending || !name.trim() || name.trim() === item.name}
                onClick={() =>
                  updateItem.mutate(
                    { id: item.id, input: { name: name.trim() } },
                    { onSuccess: () => setRenaming(false) }
                  )
                }
              >
                {updateItem.isPending ? "Saving..." : "Save name"}
              </button>
              <button
                className="text-xs text-neutral-500 underline"
                onClick={() => {
                  setName(item.name);
                  setRenaming(false);
                }}
              >
                Cancel
              </button>
            </span>
          ) : (
            <button
              className="text-xs font-medium text-neutral-500 underline"
              onClick={() => {
                setName(item.name);
                setRenaming(true);
              }}
            >
              Rename
            </button>
          )}
          <button
            className="text-xs font-medium text-neutral-500 underline"
            onClick={() => updateItem.mutate({ id: item.id, input: { isAvailable: !item.isAvailable } })}
          >
            {item.isAvailable ? "Disable" : "Enable"}
          </button>
        </div>
        <div className="border-t border-soft-sage/60 pt-2">
          <RecipeControl item={item} />
        </div>
        {/* Covers the rename and the price edit alike — before this, a
            refused save (a name already used in this category) failed
            silently and the manager was left staring at an unchanged card. */}
        {updateItem.isError && (
          <p className="text-xs text-red-600" role="alert">
            {updateItem.error instanceof ApiError ? updateItem.error.message : "Couldn't save that change."}
          </p>
        )}

        {!item.isAvailable && (
          <div className="border-t border-soft-sage/60 pt-2">
            <DeleteItemControl item={item} />
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Lets a manager/owner add a new dish's name, price, and photo together in
 * one step — matching how a new item is added to a real menu, instead of
 * creating a text-only row first and only finding the photo option
 * afterward on the resulting card. The photo is picked locally (a preview
 * blob URL) and only actually uploaded once the item itself is created
 * successfully, since the upload endpoint needs a real item id.
 */
function AddItemCard({ categoryId }: { categoryId: string }) {
  const createItem = useCreateMenuItemMutation();
  const createStockItem = useCreateInventoryItemMutation();
  const setRecipe = useSetMenuItemRecipeMutation();
  const stockItems = useInventoryItemsQuery();
  const stockCategories = useInventoryCategoriesQuery();
  const uploadImage = useUploadMenuItemImageMutation();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState("");
  const [price, setPrice] = useState("");
  const [trackStock, setTrackStock] = useState(false);
  const [stockMode, setStockMode] = useState<"existing" | "new">("existing");
  const [existingStockId, setExistingStockId] = useState("");
  const [newStockName, setNewStockName] = useState("");
  const [newStockUnit, setNewStockUnit] = useState("plate");
  const [qtyPerSale, setQtyPerSale] = useState("1");
  const [busy, setBusy] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // A new stock item has to land in some stock category (the API requires
  // one). "Prepared Dishes" is the right home for anything sold by the
  // plate; the manager can move it later with the Stock page's own
  // "Change category" control, and the hint below says so.
  const categories = stockCategories.data ?? [];
  const defaultStockCategory = categories.find((c) => c.name === "Prepared Dishes") ?? categories[0];
  const defaultStockCategoryId = defaultStockCategory?.id ?? "";

  function pickFile() {
    setError(null);
    fileInputRef.current?.click();
  }

  function handleFileSelected(selected: File | undefined) {
    if (!selected) return;
    if (!ACCEPTED_IMAGE_TYPES.includes(selected.type)) {
      setError("Use a JPEG, PNG, or WebP photo.");
      return;
    }
    if (selected.size > MAX_IMAGE_BYTES) {
      setError("That photo is too large — 5 MB max.");
      return;
    }
    setError(null);
    setFile(selected);
    setPreviewUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return URL.createObjectURL(selected);
    });
  }

  function resetForm() {
    setName("");
    setPrice("");
    setTrackStock(false);
    setStockMode("existing");
    setExistingStockId("");
    setNewStockName("");
    setNewStockUnit("plate");
    setQtyPerSale("1");
    setFile(null);
    setPreviewUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
  }

  /**
   * Creates the stock item (only when it's a new one), then the menu item,
   * then attaches the recipe — in that order, because the recipe needs both
   * ids. Three calls rather than one endpoint, so they are not a single
   * transaction: if the menu item fails after a new stock item was created,
   * the leftover is a stock item sitting at 0 with nothing using it, which
   * is visible on the Stock page and deletable in a click. That is the
   * mildest failure of the three possible orderings.
   */
  async function handleSubmit() {
    if (!name.trim() || !price) return;
    if (trackStock && stockMode === "existing" && !existingStockId) return;
    if (trackStock && stockMode === "new" && (!newStockName.trim() || !newStockUnit.trim())) return;
    if (trackStock && !(Number(qtyPerSale) > 0)) return;

    setError(null);
    setBusy(true);
    try {
      let inventoryItemId = existingStockId;

      if (trackStock && stockMode === "new") {
        const created = await createStockItem.mutateAsync({
          name: newStockName.trim(),
          unit: newStockUnit.trim(),
          categoryId: defaultStockCategoryId,
          lowStockThreshold: 0,
        });
        inventoryItemId = created.id;
      }

      const item = await createItem.mutateAsync({ categoryId, name: name.trim(), price: Number(price) });

      if (trackStock && inventoryItemId) {
        await setRecipe.mutateAsync({
          id: item.id,
          input: { ingredients: [{ inventoryItemId, quantityPerSale: Number(qtyPerSale) }] },
        });
      }
      if (file) uploadImage.mutate({ itemId: item.id, file });
      resetForm();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't create that item.");
    } finally {
      setBusy(false);
    }
  }

  const isPending = busy || uploadImage.isPending;

  return (
    <div className="flex flex-col overflow-hidden rounded-xl border-2 border-dashed border-soft-sage bg-soft-sage/5">
      <button
        type="button"
        onClick={pickFile}
        className="block aspect-[4/3] w-full overflow-hidden"
        title="Add a photo"
      >
        {previewUrl ? (
          <img src={previewUrl} alt="" className="h-full w-full object-cover" />
        ) : (
          <span className="flex h-full w-full flex-col items-center justify-center gap-1 text-sage-green">
            <PlusIcon />
            <span className="text-xs font-medium">Photo</span>
          </span>
        )}
      </button>
      <input
        ref={fileInputRef}
        type="file"
        accept={ACCEPTED_IMAGE_TYPES.join(",")}
        className="hidden"
        onChange={(e) => handleFileSelected(e.target.files?.[0])}
      />
      <div className="flex flex-1 flex-col gap-2 p-3">
        <input
          placeholder="New item name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="min-h-9 rounded-md border border-soft-sage bg-white px-2 py-1 text-sm"
        />
        <input
          type="number"
          placeholder="Price"
          value={price}
          onChange={(e) => setPrice(e.target.value)}
          className="min-h-9 rounded-md border border-soft-sage bg-white px-2 py-1 text-sm"
        />
        <label className="flex items-center gap-1.5 border-t border-soft-sage/60 pt-2 text-[11px] text-neutral-600">
          <input
            type="checkbox"
            checked={trackStock}
            onChange={(e) => setTrackStock(e.target.checked)}
            className="h-3.5 w-3.5 accent-[#5B786D]"
          />
          Track stock for this item
        </label>

        {trackStock && (
          <div className="flex flex-col gap-1.5 rounded-md border border-soft-sage bg-soft-sage/10 p-2">
            <select
              value={stockMode}
              onChange={(e) => setStockMode(e.target.value as "existing" | "new")}
              className="min-h-8 rounded border border-soft-sage bg-white px-1.5 text-[11px]"
            >
              <option value="existing">Use an existing stock item</option>
              <option value="new">Create a new stock item</option>
            </select>

            {stockMode === "existing" ? (
              <select
                value={existingStockId}
                onChange={(e) => setExistingStockId(e.target.value)}
                className="min-h-8 rounded border border-soft-sage bg-white px-1.5 text-[11px]"
              >
                <option value="">Choose stock item...</option>
                {(stockItems.data ?? []).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.unit})
                  </option>
                ))}
              </select>
            ) : (
              <>
                <input
                  placeholder="Stock item name"
                  value={newStockName}
                  onChange={(e) => setNewStockName(e.target.value)}
                  className="min-h-8 rounded border border-soft-sage bg-white px-1.5 text-[11px]"
                />
                <UnitPicker
                  value={newStockUnit}
                  onChange={setNewStockUnit}
                  selectClassName="min-h-8 min-w-0 flex-1 rounded border border-soft-sage bg-white px-1 text-[11px]"
                  inputClassName="min-h-8 w-20 rounded border border-soft-sage px-1 text-[11px]"
                />
                <span className="text-[10px] leading-tight text-neutral-500">
                  Starts at 0 in {defaultStockCategory?.name ?? "your first stock category"} — record the real count on
                  the Stock page.
                </span>
              </>
            )}

            <label className="flex items-center gap-1.5 text-[11px] text-neutral-600">
              Uses per sale
              <input
                type="number"
                step="any"
                min="0"
                value={qtyPerSale}
                onChange={(e) => setQtyPerSale(e.target.value)}
                className="min-h-8 w-16 rounded border border-soft-sage bg-white px-1.5 text-[11px]"
              />
            </label>
          </div>
        )}

        <Button
          variant="secondary"
          className="mt-auto w-full"
          onClick={handleSubmit}
          disabled={
            !name.trim() ||
            !price ||
            isPending ||
            (trackStock &&
              (!(Number(qtyPerSale) > 0) ||
                (stockMode === "existing" ? !existingStockId : !newStockName.trim() || !newStockUnit.trim())))
          }
        >
          {isPending ? "Adding..." : "Add item"}
        </Button>
        {error && (
          <p className="text-xs text-red-600" role="alert">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}

function CategorySection({ category }: { category: ManagedCategoryDto }) {
  return (
    <div className="mb-8">
      <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-neutral-500">{category.name}</h2>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
        {category.items.map((item) => (
          <MenuItemCard key={item.id} item={item} categoryName={category.name} />
        ))}
        <AddItemCard categoryId={category.id} />
      </div>
    </div>
  );
}

export function MenuManagementPage() {
  usePageHeader(<h1 className="text-base font-semibold text-neutral-800">Menu Management</h1>);
  const menu = useMenuManagementQuery();
  const createCategory = useCreateCategoryMutation();
  const [categoryName, setCategoryName] = useState("");

  return (
    <PageContainer wide>
      <div className="mb-6 flex gap-2">
        <input
          placeholder="New category name"
          value={categoryName}
          onChange={(e) => setCategoryName(e.target.value)}
          className="min-h-11 flex-1 rounded-lg border border-soft-sage px-3 py-2"
        />
        <Button
          variant="primary"
          onClick={() =>
            createCategory.mutate({ name: categoryName.trim() }, { onSuccess: () => setCategoryName("") })
          }
          disabled={!categoryName.trim() || createCategory.isPending}
        >
          Add Category
        </Button>
      </div>

      {menu.isLoading && <p className="text-neutral-500">Loading menu...</p>}
      {menu.isError && (
        <p className="rounded-lg bg-red-50 p-4 text-red-700" role="alert">
          Couldn't load the menu.
        </p>
      )}
      {menu.data?.map((category) => (
        <CategorySection key={category.id} category={category} />
      ))}
    </PageContainer>
  );
}
