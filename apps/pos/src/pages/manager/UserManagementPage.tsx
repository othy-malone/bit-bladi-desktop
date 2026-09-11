import { useState } from "react";
import { ROLES } from "@bit-bladi/types";
import type { Role } from "@bit-bladi/types";
import { PIN_MAX_LENGTH, isPrivilegedRole, pinPolicyError } from "@bit-bladi/validation";
import { Button, StatusBadge } from "@bit-bladi/ui";
import { PageContainer } from "../../components/PageContainer";
import { usePageHeader } from "../../lib/PageHeaderContext";
import { useAuth } from "../../lib/AuthContext";
import { ApiError } from "../../lib/apiClient";
import { useCreateUserMutation, useUpdateUserMutation, useUsersQuery } from "../../lib/managerQueries";

function digitsOnly(value: string) {
  return value.replace(/\D/g, "").slice(0, PIN_MAX_LENGTH);
}

function pinHint(role: Role) {
  return isPrivilegedRole(role) ? "6-digit PIN" : "PIN (4–6 digits)";
}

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

/**
 * A PIN set here is temporary: the person must choose their own at their
 * next sign-in (the server enforces it), so the manager who typed it never
 * keeps knowing a working PIN.
 */
function ResetPinControl({ userId, role }: { userId: string; role: Role }) {
  const updateUser = useUpdateUserMutation();
  const [open, setOpen] = useState(false);
  const [pin, setPin] = useState("");
  const policyError = pin.length >= 4 ? pinPolicyError(pin, role) : null;

  if (!open) {
    return (
      <button className="text-sm text-sage-green underline" onClick={() => setOpen(true)}>
        Reset PIN
      </button>
    );
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex items-center gap-1">
        <input
          type="password"
          placeholder={`New ${pinHint(role)}`}
          inputMode="numeric"
          autoComplete="off"
          value={pin}
          onChange={(e) => setPin(digitsOnly(e.target.value))}
          className="min-h-9 w-40 rounded border border-soft-sage px-2 py-1 text-sm"
        />
        <button
          className="text-sm text-sage-green underline disabled:text-neutral-300"
          disabled={pin.length < 4 || Boolean(policyError) || updateUser.isPending}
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
      {policyError && <p className="max-w-xs text-right text-xs text-red-700">{policyError}</p>}
      {updateUser.isError && (
        <p className="max-w-xs text-right text-xs text-red-700" role="alert">
          {updateUser.error instanceof ApiError ? updateUser.error.message : "Couldn't reset the PIN."}
        </p>
      )}
    </div>
  );
}

export function UserManagementPage() {
  const { user: actor } = useAuth();
  const users = useUsersQuery();
  const createUser = useCreateUserMutation();
  const updateUser = useUpdateUserMutation();

  const [form, setForm] = useState({ name: "", pin: "", role: "WAITER" as Role });
  const policyError = form.pin.length >= 4 ? pinPolicyError(form.pin, form.role) : null;

  function handleCreate() {
    if (!form.name.trim() || form.pin.length < 4 || policyError) return;
    createUser.mutate(form, {
      onSuccess: () => setForm({ name: "", pin: "", role: "WAITER" }),
    });
  }

  usePageHeader(<h1 className="text-base font-semibold text-neutral-800">Users</h1>);
  return (
    <PageContainer>
      <div className="mb-6 rounded-lg border border-soft-sage bg-white shadow-sm p-4">
        <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-neutral-500">Add staff account</h2>
        {createUser.isError && (
          <p className="mb-2 text-sm text-red-700" role="alert">
            {createUser.error instanceof ApiError ? createUser.error.message : "Couldn't create the user."}
          </p>
        )}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <input
            placeholder="Full name"
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
            className="min-h-11 rounded-lg border border-soft-sage px-3 py-2"
          />
          <input
            type="password"
            placeholder={`Starting ${pinHint(form.role)}`}
            inputMode="numeric"
            autoComplete="off"
            value={form.pin}
            onChange={(e) => setForm({ ...form, pin: digitsOnly(e.target.value) })}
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
        {policyError && <p className="mt-2 text-sm text-red-700">{policyError}</p>}
        <p className="mt-2 text-xs text-neutral-500">
          Give the new staff member this starting PIN. At their first sign-in they must choose their own, so
          only they know it. Owners and managers use 6 digits; easy PINs (1111, 1234, years) are refused.
        </p>
        <Button
          variant="primary"
          className="mt-3"
          onClick={handleCreate}
          disabled={createUser.isPending || !form.name.trim() || form.pin.length < 4 || Boolean(policyError)}
        >
          {createUser.isPending ? "Creating..." : "Create User"}
        </Button>
      </div>

      {users.isLoading && <p className="text-neutral-500">Loading users...</p>}
      {users.data && (
        <div className="rounded-lg border border-soft-sage bg-white shadow-sm">
          {users.data.map((u) => {
            const isOwnerAndActorIsManager = u.role === "OWNER" && actor?.role === "MANAGER";
            return (
              <div
                key={u.id}
                className="flex flex-wrap items-center justify-between gap-2 border-b border-soft-sage/60 p-3 last:border-0"
              >
                <div>
                  <div className="font-medium">
                    {u.name} <span className="text-sm text-neutral-500">({u.role})</span>
                  </div>
                  {u.isActive && u.mustChangePin && (
                    <div className="text-xs text-amber-700">Must choose a new PIN at next sign-in</div>
                  )}
                </div>
                <div className="flex items-center gap-3">
                  <StatusBadge status={u.isActive ? "Active" : "Disabled"} tone={u.isActive ? "success" : "neutral"} />
                  {!isOwnerAndActorIsManager && (
                    <EditNameControl userId={u.id} currentName={u.name} isSelf={u.id === actor?.id} />
                  )}
                  {!isOwnerAndActorIsManager && <ResetPinControl userId={u.id} role={u.role} />}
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
    </PageContainer>
  );
}
