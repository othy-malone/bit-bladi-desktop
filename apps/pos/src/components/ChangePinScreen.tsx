import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { PIN_MAX_LENGTH, pinPolicyError, isPrivilegedRole } from "@bit-bladi/validation";
import { useAuth } from "../lib/AuthContext";
import { ApiError } from "../lib/apiClient";

const inputClass =
  "min-h-11 w-full rounded-lg border border-soft-sage px-3 py-2 text-center text-lg tracking-[0.4em] focus:outline-none focus:ring-2 focus:ring-sage-green";

function digitsOnly(value: string) {
  return value.replace(/\D/g, "").slice(0, PIN_MAX_LENGTH);
}

/**
 * Shown instead of the whole POS while `user.mustChangePin` is set: the PIN
 * is too easy to guess, or someone else set it (or has seen it). The server
 * refuses every other action until a new PIN is chosen, so this screen isn't
 * just a nudge — it's the only thing that works.
 */
export function ChangePinScreen() {
  const { user, changePin, logout } = useAuth();
  const navigate = useNavigate();
  const [currentPin, setCurrentPin] = useState("");
  const [newPin, setNewPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");

  const mutation = useMutation({ mutationFn: () => changePin(currentPin, newPin) });

  if (!user) return null;

  const policyError = newPin.length >= 4 ? pinPolicyError(newPin, user.role) : null;
  const mismatch = confirmPin.length > 0 && confirmPin !== newPin;
  const canSubmit =
    currentPin.length >= 4 && newPin.length >= 4 && !policyError && confirmPin === newPin && !mutation.isPending;
  const privileged = isPrivilegedRole(user.role);

  return (
    <div className="flex min-h-screen items-center justify-center bg-warm-white px-4">
      <form
        className="w-full max-w-md rounded-2xl border border-soft-sage bg-white p-6 shadow-lg"
        onSubmit={(e) => {
          e.preventDefault();
          if (canSubmit) mutation.mutate();
        }}
      >
        <h1 className="text-center text-xl font-semibold text-sage-green">Choose a new PIN</h1>
        <p className="mt-2 text-center text-sm text-neutral-600">
          Hi {user.name}. Your PIN is too easy to guess, or it was set or seen by someone else. Choose a new PIN that
          only you know before you continue.
        </p>
        <p className="mt-1 text-center text-xs text-neutral-500">
          {privileged ? "Owners and managers need 6 digits." : "4 to 6 digits."} Avoid repeats (1111), runs (1234),
          years and dates.
        </p>

        <label className="mt-5 block text-sm font-medium text-neutral-700">
          Current PIN
          <input
            type="password"
            inputMode="numeric"
            autoComplete="off"
            value={currentPin}
            onChange={(e) => setCurrentPin(digitsOnly(e.target.value))}
            className={inputClass}
            aria-label="Current PIN"
          />
        </label>
        <label className="mt-3 block text-sm font-medium text-neutral-700">
          New PIN
          <input
            type="password"
            inputMode="numeric"
            autoComplete="off"
            value={newPin}
            onChange={(e) => setNewPin(digitsOnly(e.target.value))}
            className={inputClass}
            aria-label="New PIN"
          />
        </label>
        <label className="mt-3 block text-sm font-medium text-neutral-700">
          New PIN again
          <input
            type="password"
            inputMode="numeric"
            autoComplete="off"
            value={confirmPin}
            onChange={(e) => setConfirmPin(digitsOnly(e.target.value))}
            className={inputClass}
            aria-label="Confirm new PIN"
          />
        </label>

        {policyError && <p className="mt-3 text-sm text-red-700">{policyError}</p>}
        {mismatch && <p className="mt-3 text-sm text-red-700">The two new PINs don't match.</p>}
        {mutation.isError && (
          <p className="mt-3 text-sm text-red-700" role="alert">
            {mutation.error instanceof ApiError ? mutation.error.message : "Couldn't change the PIN. Try again."}
          </p>
        )}

        <button
          type="submit"
          disabled={!canSubmit}
          className="mt-5 min-h-12 w-full rounded-lg bg-sage-green text-base font-semibold text-white transition hover:opacity-90 disabled:opacity-50"
        >
          {mutation.isPending ? "Saving..." : "Save new PIN"}
        </button>
        <button
          type="button"
          onClick={() => {
            navigate("/login", { replace: true });
            void logout();
          }}
          className="mt-3 w-full text-center text-sm text-neutral-500 underline"
        >
          Log out
        </button>
      </form>
    </div>
  );
}
