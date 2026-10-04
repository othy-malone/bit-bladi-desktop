import { useState } from "react";
import type { TableDto } from "@bit-bladi/types";
import { Button, StatusBadge } from "@bit-bladi/ui";
import { PageContainer } from "../../components/PageContainer";
import { usePageHeader } from "../../lib/PageHeaderContext";
import { ApiError } from "../../lib/apiClient";
import { useCreateTableMutation, useTablesForManagementQuery, useUpdateTableMutation } from "../../lib/managerQueries";

/** "Remove table T05 permanently?" — removal can't be undone, so it always asks first. */
function ConfirmRemoveDialog({
  table,
  isPending,
  error,
  onConfirm,
  onCancel,
}: {
  table: TableDto;
  isPending: boolean;
  error: string | null;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 px-4"
      role="alertdialog"
      aria-modal="true"
      aria-label={`Remove table ${table.number}`}
    >
      <div className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-2xl">
        <p className="text-lg font-semibold text-neutral-800">Remove Table {table.number} permanently?</p>
        <p className="mt-2 text-sm text-neutral-600">
          It will disappear from All tables and the staff floor, and it can't be restored. Its past orders, bills,
          payments and receipts are kept and still appear in reports.
        </p>
        {error && (
          <p className="mt-3 rounded-lg bg-red-50 p-2 text-sm text-red-700" role="alert">
            {error}
          </p>
        )}
        <div className="mt-5 flex gap-2">
          <Button variant="ghost" className="flex-1" onClick={onCancel} disabled={isPending}>
            Cancel
          </Button>
          <Button variant="danger" className="flex-1" onClick={onConfirm} disabled={isPending}>
            {isPending ? "Removing..." : "Remove permanently"}
          </Button>
        </div>
      </div>
    </div>
  );
}

function TableRow({ table }: { table: TableDto }) {
  const updateTable = useUpdateTableMutation();
  const [confirming, setConfirming] = useState(false);
  const isOccupied = table.status === "OCCUPIED";

  return (
    <div className="flex items-center justify-between border-b border-soft-sage/60 py-2 last:border-0">
      <div>
        <span className="font-medium">Table {table.number}</span>
        <span className="ml-2 text-sm text-neutral-500">Seats {table.capacity}</span>
        {isOccupied && <span className="ml-2"><StatusBadge status="Occupied" tone="neutral" /></span>}
      </div>
      <button
        className="text-sm text-burgundy underline disabled:cursor-not-allowed disabled:text-neutral-300"
        disabled={updateTable.isPending || isOccupied}
        title={isOccupied ? "Settle or clear this table's order and bill before removing it" : undefined}
        onClick={() => {
          updateTable.reset();
          setConfirming(true);
        }}
      >
        Remove
      </button>
      {confirming && (
        <ConfirmRemoveDialog
          table={table}
          isPending={updateTable.isPending}
          error={
            updateTable.isError
              ? updateTable.error instanceof ApiError
                ? updateTable.error.message
                : "Couldn't remove the table."
              : null
          }
          onCancel={() => setConfirming(false)}
          onConfirm={() =>
            updateTable.mutate({ id: table.id, input: { isActive: false } }, { onSuccess: () => setConfirming(false) })
          }
        />
      )}
    </div>
  );
}

export function TableManagementPage() {
  const tables = useTablesForManagementQuery();
  const createTable = useCreateTableMutation();
  const [number, setNumber] = useState("");
  const [capacity, setCapacity] = useState("4");

  function handleAdd() {
    if (!number.trim() || !capacity) return;
    createTable.mutate(
      { number: number.trim(), capacity: Number(capacity) },
      { onSuccess: () => setNumber("") }
    );
  }

  usePageHeader(<h1 className="text-base font-semibold text-neutral-800">Tables</h1>);
  return (
    <PageContainer>
      <p className="mb-4 text-sm text-neutral-500">
        Add or remove tables from the floor. Removing a table is permanent: it disappears from this list and the
        staff tables grid and can't be restored. Its past orders, bills and payments are kept for reports. A
        table with an open order or bill can't be removed until it's settled or cleared.
      </p>

      <div className="mb-6 rounded-lg border border-soft-sage bg-white shadow-sm p-4">
        <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-neutral-500">Add a table</h2>
        {createTable.isError && (
          <p className="mb-2 text-sm text-red-700" role="alert">
            {createTable.error instanceof ApiError ? createTable.error.message : "Couldn't add the table."}
          </p>
        )}
        <div className="flex gap-2">
          <input
            placeholder="Table number, e.g. T33"
            value={number}
            onChange={(e) => setNumber(e.target.value)}
            className="min-h-11 flex-1 rounded-lg border border-soft-sage px-3 py-2"
          />
          <input
            type="number"
            min="1"
            placeholder="Seats"
            value={capacity}
            onChange={(e) => setCapacity(e.target.value)}
            className="min-h-11 w-24 rounded-lg border border-soft-sage px-3 py-2"
          />
          <Button variant="primary" onClick={handleAdd} disabled={!number.trim() || !capacity || createTable.isPending}>
            {createTable.isPending ? "Adding..." : "Add"}
          </Button>
        </div>
      </div>

      <div className="rounded-lg border border-soft-sage bg-white shadow-sm p-4">
        <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-neutral-500">All tables</h2>
        {tables.isLoading && <p className="text-sm text-neutral-500">Loading tables...</p>}
        {tables.isError && (
          <p className="rounded-lg bg-red-50 p-3 text-sm text-red-700" role="alert">
            Couldn't load tables.
          </p>
        )}
        {tables.data?.length === 0 && <p className="text-sm text-neutral-500">No tables yet.</p>}
        {tables.data?.map((table) => (
          <TableRow key={table.id} table={table} />
        ))}
      </div>
    </PageContainer>
  );
}
