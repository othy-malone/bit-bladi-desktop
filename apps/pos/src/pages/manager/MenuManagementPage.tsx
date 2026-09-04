import { useState } from "react";
import { formatMoney } from "@bit-bladi/types";
import type { CategoryDto, MenuItemDto } from "@bit-bladi/types";
import { Button, StatusBadge } from "@bit-bladi/ui";
import { ManagerLayout } from "../../components/ManagerLayout";
import {
  useCreateCategoryMutation,
  useCreateMenuItemMutation,
  useMenuManagementQuery,
  useUpdateMenuItemMutation,
} from "../../lib/managerQueries";

function MenuItemRow({ item, categoryId }: { item: MenuItemDto; categoryId: string }) {
  const updateItem = useUpdateMenuItemMutation();
  const [editing, setEditing] = useState(false);
  const [price, setPrice] = useState(item.price);

  return (
    <div className="flex items-center justify-between border-b border-soft-sage/60 py-2 last:border-0">
      <div>
        <div className="font-medium">{item.name}</div>
        {!item.isAvailable && <StatusBadge status="Disabled" tone="neutral" />}
      </div>
      <div className="flex items-center gap-2">
        {editing ? (
          <>
            <input
              type="number"
              value={price}
              onChange={(e) => setPrice(e.target.value)}
              className="w-24 rounded-md border border-soft-sage px-2 py-1 text-sm"
            />
            <button
              className="text-sm text-sage-green underline"
              onClick={() =>
                updateItem.mutate(
                  { id: item.id, input: { price: Number(price) } },
                  { onSuccess: () => setEditing(false) }
                )
              }
            >
              Save
            </button>
          </>
        ) : (
          <button className="text-muted-gold underline" onClick={() => setEditing(true)}>
            {formatMoney(item.price)}
          </button>
        )}
        <button
          className="text-sm text-neutral-500 underline"
          onClick={() =>
            updateItem.mutate({ id: item.id, input: { isAvailable: !item.isAvailable } })
          }
        >
          {item.isAvailable ? "Disable" : "Enable"}
        </button>
      </div>
      <input type="hidden" value={categoryId} readOnly />
    </div>
  );
}

function AddItemForm({ categoryId }: { categoryId: string }) {
  const createItem = useCreateMenuItemMutation();
  const [name, setName] = useState("");
  const [price, setPrice] = useState("");

  function handleSubmit() {
    if (!name.trim() || !price) return;
    createItem.mutate(
      { categoryId, name: name.trim(), price: Number(price) },
      { onSuccess: () => { setName(""); setPrice(""); } }
    );
  }

  return (
    <div className="mt-2 flex gap-2">
      <input
        placeholder="New item name"
        value={name}
        onChange={(e) => setName(e.target.value)}
        className="flex-1 rounded-md border border-soft-sage px-2 py-1.5 text-sm"
      />
      <input
        type="number"
        placeholder="Price"
        value={price}
        onChange={(e) => setPrice(e.target.value)}
        className="w-24 rounded-md border border-soft-sage px-2 py-1.5 text-sm"
      />
      <Button variant="secondary" onClick={handleSubmit} disabled={createItem.isPending}>
        Add
      </Button>
    </div>
  );
}

function CategorySection({ category }: { category: CategoryDto }) {
  return (
    <div className="mb-4 rounded-lg border border-soft-sage bg-white p-4">
      <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-neutral-500">{category.name}</h2>
      {category.items.length === 0 ? (
        <p className="text-sm text-neutral-500">No items yet.</p>
      ) : (
        category.items.map((item) => <MenuItemRow key={item.id} item={item} categoryId={category.id} />)
      )}
      <AddItemForm categoryId={category.id} />
    </div>
  );
}

export function MenuManagementPage() {
  const menu = useMenuManagementQuery();
  const createCategory = useCreateCategoryMutation();
  const [categoryName, setCategoryName] = useState("");

  return (
    <ManagerLayout>
      <h1 className="mb-4 text-lg font-semibold text-neutral-800">Menu Management</h1>

      <div className="mb-4 flex gap-2">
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
    </ManagerLayout>
  );
}
