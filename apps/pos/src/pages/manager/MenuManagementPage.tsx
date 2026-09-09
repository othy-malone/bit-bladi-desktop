import { useRef, useState } from "react";
import { formatMoney } from "@bit-bladi/types";
import type { CategoryDto, MenuItemDto } from "@bit-bladi/types";
import { Button, StatusBadge } from "@bit-bladi/ui";
import { PageContainer } from "../../components/PageContainer";
import { MenuItemImage } from "../../components/MenuItemImage";
import { ApiError } from "../../lib/apiClient";
import { usePageHeader } from "../../lib/PageHeaderContext";
import {
  useCreateCategoryMutation,
  useCreateMenuItemMutation,
  useDeleteMenuItemImageMutation,
  useDeleteMenuItemMutation,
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
 * Only ever shown on an already-disabled item (see MenuItemCard below) —
 * the server independently refuses to delete an available item, or one
 * with real order history, but surfacing the "Disable" step as a
 * precondition here means a manager only hits that second, less obvious
 * rejection (order history) on an item actually worth trying to delete.
 */
function DeleteItemControl({ item }: { item: MenuItemDto }) {
  const deleteItem = useDeleteMenuItemMutation();
  const [confirming, setConfirming] = useState(false);

  if (!confirming) {
    return (
      <button className="text-xs font-medium text-red-600 underline" onClick={() => setConfirming(true)}>
        Delete
      </button>
    );
  }

  return (
    <div className="flex items-center gap-1.5">
      <span className="text-xs text-neutral-500">Delete permanently?</span>
      <button
        className="text-xs font-medium text-red-600 underline disabled:text-neutral-300"
        disabled={deleteItem.isPending}
        onClick={() => deleteItem.mutate(item.id)}
      >
        {deleteItem.isPending ? "Deleting..." : "Confirm"}
      </button>
      <button className="text-xs text-neutral-500 underline" onClick={() => setConfirming(false)} disabled={deleteItem.isPending}>
        Cancel
      </button>
      {deleteItem.isError && (
        <p className="w-full text-xs text-red-600" role="alert">
          {deleteItem.error instanceof ApiError ? deleteItem.error.message : "Couldn't delete this item."}
        </p>
      )}
    </div>
  );
}

function MenuItemCard({ item, categoryName }: { item: MenuItemDto; categoryName: string }) {
  const updateItem = useUpdateMenuItemMutation();
  const [editing, setEditing] = useState(false);
  const [price, setPrice] = useState(item.price);

  return (
    <div className="flex flex-col overflow-hidden rounded-xl border border-soft-sage bg-white shadow-sm">
      <ItemPhotoControl item={item} categoryName={categoryName} />
      <div className="flex flex-1 flex-col gap-2 p-3">
        <div className="flex items-start justify-between gap-2">
          <span className="min-w-0 truncate text-sm font-medium text-neutral-800">{item.name}</span>
          {!item.isAvailable && <StatusBadge status="Disabled" tone="neutral" />}
        </div>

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
          <button
            className="text-xs font-medium text-neutral-500 underline"
            onClick={() => updateItem.mutate({ id: item.id, input: { isAvailable: !item.isAvailable } })}
          >
            {item.isAvailable ? "Disable" : "Enable"}
          </button>
        </div>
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
  const uploadImage = useUploadMenuItemImageMutation();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState("");
  const [price, setPrice] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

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
    setFile(null);
    setPreviewUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
  }

  function handleSubmit() {
    if (!name.trim() || !price) return;
    createItem.mutate(
      { categoryId, name: name.trim(), price: Number(price) },
      {
        onSuccess: (created) => {
          if (file) uploadImage.mutate({ itemId: created.id, file });
          resetForm();
        },
      }
    );
  }

  const isPending = createItem.isPending || uploadImage.isPending;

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
        <Button
          variant="secondary"
          className="mt-auto w-full"
          onClick={handleSubmit}
          disabled={!name.trim() || !price || isPending}
        >
          {isPending ? "Adding..." : "Add item"}
        </Button>
        {(error || createItem.isError) && (
          <p className="text-xs text-red-600">
            {error ?? (createItem.error instanceof ApiError ? createItem.error.message : "Couldn't add the item.")}
          </p>
        )}
      </div>
    </div>
  );
}

function CategorySection({ category }: { category: CategoryDto }) {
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
