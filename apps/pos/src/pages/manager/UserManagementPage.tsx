import { useState } from "react";
import { ROLES } from "@bit-bladi/types";
import type { Role } from "@bit-bladi/types";
import { Button, StatusBadge } from "@bit-bladi/ui";
import { ManagerLayout } from "../../components/ManagerLayout";
import { useAuth } from "../../lib/AuthContext";
import { ApiError } from "../../lib/apiClient";
import { useCreateUserMutation, useUpdateUserMutation, useUsersQuery } from "../../lib/managerQueries";

const PIN_PATTERN = /^\d{4}$/;

function EditNameControl({ userId, currentName, isSelf }: { userId: string; currentName: string; isSelf: boolean }) {
  const updateUser = useUpdateUserMutation();
  const { refreshUser } = useAuth();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(currentName);

  if (!open) {
    return (
      <button
        className="text-sm text-sage-green underline"
        onClick={() => {
          setName(currentName);
          setOpen(true);
        }}
      >
        Edit name
      </button>
    );
  }

  return (
    <div className="flex items-center gap-1">
      <input
        placeholder="Full name"
        value={name}
        onChange={(e) => setName(e.target.value)}
        className="min-h-9 w-36 rounded border border-soft-sage px-2 py-1 text-sm"
      />
      <button
        className="text-sm text-sage-green underline disabled:text-neutral-300"
        disabled={!name.trim() || name.trim() === currentName || updateUser.isPending}
        onClick={() =>
          updateUser.mutate(
            { id: userId, input: { name: name.trim() } },
            {
              onSuccess: () => {
                setOpen(false);
                if (isSelf) void refreshUser();
              },
            }
          )
        }
      >
        Save
      </button>
      <button className="text-sm text-neutral-500 underline" onClick={() => setOpen(false)}>
        Cancel
      </button>
    </div>
  );
}

function ResetPinControl({ userId }: { userId: string }) {
  const updateUser = useUpdateUserMutation();
  const [open, setOpen] = useState(false);
  const [pin, setPin] = useState("");

  if (!open) {
    return (
      <button className="text-sm text-sage-green underline" onClick={() => setOpen(true)}>
        Reset PIN
      </button>
    );
  }

  return (
    <div className="flex items-center gap-1">
      <input
        placeholder="New 4-digit PIN"
        inputMode="numeric"
        maxLength={4}
        value={pin}
        onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))}
        className="min-h-9 w-28 rounded border border-soft-sage px-2 py-1 text-sm"
      />
      <button
        className="text-sm text-sage-green underline disabled:text-neutral-300"
        disabled={!PIN_PATTERN.test(pin) || updateUser.isPending}
        onClick={() =>
          updateUser.mutate(
            { id: userId, input: { pin } },
            {
              onSuccess: () => {
                setOpen(false);
                setPin("");
              },
            }
          )
        }
      >
        Save
      </button>
      <button className="text-sm text-neutral-500 underline" onClick={() => setOpen(false)}>
        Cancel
      </button>
    </div>
  );
}

export function UserManagementPage() {
  const { user: actor } = useAuth();
  const users = useUsersQuery();
  const createUser = useCreateUserMutation();
  const updateUser = useUpdateUserMutation();

  const [form, setForm] = useState({ name: "", email: "", pin: "", role: "WAITER" as Role });

  function handleCreate() {
    if (!form.name.trim() || !form.email.trim() || !PIN_PATTERN.test(form.pin)) return;
    createUser.mutate(form, {
      onSuccess: () => setForm({ name: "", email: "", pin: "", role: "WAITER" }),
    });
  }

  return (
    <ManagerLayout>
      <h1 className="mb-4 text-lg font-semibold text-neutral-800">Users</h1>

      <div className="mb-6 rounded-lg border border-soft-sage bg-white p-4">
        <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-neutral-500">Add staff account</h2>
        {createUser.isError && (
          <p className="mb-2 text-sm text-red-700" role="alert">
            {createUser.error instanceof ApiError ? createUser.error.message : "Couldn't create the user."}
          </p>
        )}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <input
            placeholder="Full name"
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
            className="min-h-11 rounded-lg border border-soft-sage px-3 py-2"
          />
          <input
            placeholder="Email"
            type="email"
            value={form.email}
            onChange={(e) => setForm({ ...form, email: e.target.value })}
            className="min-h-11 rounded-lg border border-soft-sage px-3 py-2"
          />
          <input
            placeholder="4-digit PIN"
            inputMode="numeric"
            maxLength={4}
            value={form.pin}
            onChange={(e) => setForm({ ...form, pin: e.target.value.replace(/\D/g, "") })}
            className="min-h-11 rounded-lg border border-soft-sage px-3 py-2"
          />
          <select
            value={form.role}
            onChange={(e) => setForm({ ...form, role: e.target.value as Role })}
            className="min-h-11 rounded-lg border border-soft-sage px-3 py-2"
          >
            {ROLES.filter((role) => role !== "OWNER" || actor?.role === "OWNER").map((role) => (
              <option key={role} value={role}>
                {role}
              </option>
            ))}
          </select>
        </div>
        <p className="mt-2 text-xs text-neutral-500">
          Tell the new staff member their PIN — they'll use it to sign in and it will show on their receipts.
        </p>
        <Button variant="primary" className="mt-3" onClick={handleCreate} disabled={createUser.isPending}>
          {createUser.isPending ? "Creating..." : "Create User"}
        </Button>
      </div>

      {users.isLoading && <p className="text-neutral-500">Loading users...</p>}
      {users.data && (
        <div className="rounded-lg border border-soft-sage bg-white">
          {users.data.map((u) => {
            const isOwnerAndActorIsManager = u.role === "OWNER" && actor?.role === "MANAGER";
            return (
              <div
                key={u.id}
                className="flex items-center justify-between border-b border-soft-sage/60 p-3 last:border-0"
              >
                <div>
                  <div className="font-medium">
                    {u.name} <span className="text-sm text-neutral-500">({u.role})</span>
                  </div>
                  <div className="text-sm text-neutral-500">{u.email}</div>
                </div>
                <div className="flex items-center gap-3">
                  <StatusBadge status={u.isActive ? "Active" : "Disabled"} tone={u.isActive ? "success" : "neutral"} />
                  {!isOwnerAndActorIsManager && (
                    <EditNameControl userId={u.id} currentName={u.name} isSelf={u.id === actor?.id} />
                  )}
                  {!isOwnerAndActorIsManager && <ResetPinControl userId={u.id} />}
                  <button
                    className="text-sm text-sage-green underline disabled:cursor-not-allowed disabled:text-neutral-300"
                    disabled={isOwnerAndActorIsManager || updateUser.isPending}
                    onClick={() => updateUser.mutate({ id: u.id, input: { isActive: !u.isActive } })}
                  >
                    {u.isActive ? "Disable" : "Enable"}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </ManagerLayout>
  );
}
