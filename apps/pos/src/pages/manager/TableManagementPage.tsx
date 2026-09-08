import { useState } from "react";
import type { TableDto } from "@bit-bladi/types";
import { Button, StatusBadge } from "@bit-bladi/ui";
import { PageContainer } from "../../components/PageContainer";
import { usePageHeader } from "../../lib/PageHeaderContext";
import { ApiError } from "../../lib/apiClient";
import { useCreateTableMutation, useTablesForManagementQuery, useUpdateTableMutation } from "../../lib/managerQueries";

function TableRow({ table }: { table: TableDto }) {
  const updateTable = useUpdateTableMutation();
  const isOccupied = table.status === "OCCUPIED";

  return (
    <div className="flex items-center justify-between border-b border-soft-sage/60 py-2 last:border-0">
      <div>
        <span className="font-medium">Table {table.number}</span>
        <span className="ml-2 text-sm text-neutral-500">Seats {table.capacity}</span>
        {!table.isActive && <span className="ml-2"><StatusBadge status="Removed" tone="neutral" /></span>}
      </div>
      <div className="flex items-center gap-3">
        {updateTable.isError && updateTable.variables?.id === table.id && (
          <span className="text-xs text-red-700">
            {updateTable.error instanceof ApiError ? updateTable.error.message : "Couldn't update table."}
          </span>
        )}
        <button
          className="text-sm text-sage-green underline disabled:cursor-not-allowed disabled:text-neutral-300"
          disabled={updateTable.isPending || (table.isActive && isOccupied)}
          title={table.isActive && isOccupied ? "Cannot remove a table that is currently occupied" : undefined}
          onClick={() => updateTable.mutate({ id: table.id, input: { isActive: !table.isActive } })}
        >
          {table.isActive ? "Remove" : "Restore"}
        </button>
      </div>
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
        Add or remove tables from the floor. Removing a table only hides it from the staff tables grid — its
        past orders/bills are kept, and it can be restored any time. A currently-occupied table can't be
        removed.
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
