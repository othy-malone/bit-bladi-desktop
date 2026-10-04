import { useState } from "react";
import { staffRoleLabel } from "@bit-bladi/types";
import type { Role } from "@bit-bladi/types";

// What the role picker offers: the four roles, with Waitress beside Waiter.
const ROLE_CHOICES = ["OWNER", "MANAGER", "CASHIER", "WAITER", "WAITRESS"] as const;
type RoleChoice = (typeof ROLE_CHOICES)[number];
const roleOfChoice = (choice: RoleChoice): Role => (choice === "WAITRESS" ? "WAITER" : choice);
import { PIN_MAX_LENGTH, isPrivilegedRole, pinPolicyError } from "@bit-bladi/validation";
import { Button, StatusBadge } from "@bit-bladi/ui";
import { PageContainer } from "../../components/PageContainer";
import { usePageHeader } from "../../lib/PageHeaderContext";
import { useAuth } from "../../lib/AuthContext";
import { ApiError } from "../../lib/apiClient";
import {
  useCreateUserMutation,
  useDeleteUserMutation,
  useUpdateUserMutation,
  useUsersQuery,
} from "../../lib/managerQueries";

/**
 * Permanent, unlike Disable: the account leaves this list for good and can
 * never sign in again, while every order, bill, payment, shift and audit
 * record they took part in keeps their name.
 */
function DeleteUserControl({ userId, name }: { userId: string; name: string }) {
  const deleteUser = useDeleteUserMutation();
  const [confirming, setConfirming] = useState(false);

  return (
    <>
      <button
        className="text-sm text-red-600 underline"
        onClick={() => {
          deleteUser.reset();
          setConfirming(true);
        }}
      >
        Delete permanently
      </button>
      {confirming && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 px-4"
          role="alertdialog"
          aria-modal="true"
          aria-label={`Delete ${name} permanently`}
        >
          <div className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-2xl">
            <p className="text-lg font-semibold text-neutral-800">Delete user permanently?</p>
            <p className="mt-1 text-sm font-medium text-neutral-700">{name}</p>
            <p className="mt-2 text-sm text-neutral-600">
              This permanently removes the user account. Historical orders, bills, payments, receipts, audit records,
              accountability records, and other historical activity will be preserved.
            </p>
            {deleteUser.isError && (
              <p className="mt-3 rounded-lg bg-red-50 p-2 text-sm text-red-700" role="alert">
                {deleteUser.error instanceof ApiError ? deleteUser.error.message : "Couldn't delete this user."}
              </p>
            )}
            <div className="mt-5 flex gap-2">
              <Button variant="ghost" className="flex-1" onClick={() => setConfirming(false)} disabled={deleteUser.isPending}>
                Cancel
              </Button>
              <Button
                variant="danger"
                className="flex-1"
                disabled={deleteUser.isPending}
                onClick={() => deleteUser.mutate(userId, { onSuccess: () => setConfirming(false) })}
              >
                {deleteUser.isPending ? "Deleting..." : "Confirm Delete"}
              </Button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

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

  // The picker offers Waitress next to Waiter; it is saved as role WAITER
  // with the title WAITRESS (same permissions — see STAFF_TITLES).
  const [form, setForm] = useState({ name: "", pin: "", choice: "WAITER" as RoleChoice });
  const role = roleOfChoice(form.choice);
  const policyError = form.pin.length >= 4 ? pinPolicyError(form.pin, role) : null;

  function handleCreate() {
    if (!form.name.trim() || form.pin.length < 4 || policyError) return;
    createUser.mutate(
      { name: form.name, pin: form.pin, role, title: form.choice === "WAITRESS" ? "WAITRESS" : null },
      { onSuccess: () => setForm({ name: "", pin: "", choice: "WAITER" }) }
    );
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
            placeholder={`Starting ${pinHint(role)}`}
            inputMode="numeric"
            autoComplete="off"
            value={form.pin}
            onChange={(e) => setForm({ ...form, pin: digitsOnly(e.target.value) })}
            className="min-h-11 rounded-lg border border-soft-sage px-3 py-2"
          />
          <select
            value={form.choice}
            onChange={(e) => setForm({ ...form, choice: e.target.value as RoleChoice })}
            className="min-h-11 rounded-lg border border-soft-sage px-3 py-2"
            aria-label="Role"
          >
            {ROLE_CHOICES.filter((choice) => choice !== "OWNER" || actor?.role === "OWNER").map((choice) => (
              <option key={choice} value={choice}>
                {choice}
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
                    {u.name} <span className="text-sm text-neutral-500">({staffRoleLabel(u.role, u.title)})</span>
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
                  {u.role === "WAITER" && (
                    <button
                      className="text-sm text-sage-green underline disabled:cursor-not-allowed disabled:text-neutral-300"
                      disabled={updateUser.isPending}
                      onClick={() =>
                        updateUser.mutate({ id: u.id, input: { title: u.title === "WAITRESS" ? null : "WAITRESS" } })
                      }
                    >
                      {u.title === "WAITRESS" ? "Make Waiter" : "Make Waitress"}
                    </button>
                  )}
                  <button
                    className="text-sm text-sage-green underline disabled:cursor-not-allowed disabled:text-neutral-300"
                    disabled={isOwnerAndActorIsManager || updateUser.isPending}
                    onClick={() => updateUser.mutate({ id: u.id, input: { isActive: !u.isActive } })}
                  >
                    {u.isActive ? "Disable" : "Enable"}
                  </button>
                  {!isOwnerAndActorIsManager && u.id !== actor?.id && <DeleteUserControl userId={u.id} name={u.name} />}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </PageContainer>
  );
}
