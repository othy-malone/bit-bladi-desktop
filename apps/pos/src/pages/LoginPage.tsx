import { useCallback, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import { ROLE_PERMISSIONS } from "@bit-bladi/types";
import type { Role } from "@bit-bladi/types";
import { useAuth } from "../lib/AuthContext";
import { ApiError } from "../lib/apiClient";
import loginBg from "../assets/login-bg-restaurant.jpg";

const PIN_LENGTH = 4;
const PAD_KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "clear", "0", "back"] as const;

// RequireAuth remembers whatever page bounced someone to the login screen
// (session expired mid-shift, or the previous person logged out from there)
// so a refresh-and-return works. But that "from" path belongs to whoever
// was there before — blindly returning to it can drop a different, lower-
// privileged user straight onto a page they have no access to (e.g. a
// waiter landing on /manager or a cashier-only /bills/:id after a manager's
// session expired there). Mirrors the same role checks the routes enforce
// server-side (ROLE_PERMISSIONS), so login only returns you to a page your
// own role can actually use.
function canReturnToPath(role: Role, path: string): boolean {
  if (path.startsWith("/manager")) {
    return (ROLE_PERMISSIONS.VIEW_REPORTS as readonly Role[]).includes(role);
  }
  if (path.startsWith("/bills/")) {
    return (ROLE_PERMISSIONS.SETTLE_PAYMENT as readonly Role[]).includes(role);
  }
  return true;
}

export function LoginPage() {
  const { user, login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [pin, setPin] = useState("");
  const [showPinPad, setShowPinPad] = useState(false);

  const mutation = useMutation({
    mutationFn: (value: string) => login(value),
    onSuccess: (loggedInUser) => {
      const from = (location.state as { from?: string } | null)?.from;
      const redirectTo = from && canReturnToPath(loggedInUser.role, from) ? from : "/";
      navigate(redirectTo, { replace: true });
    },
    onError: () => setPin(""),
  });

  const submit = useCallback(
    (value: string) => {
      if (value.length === PIN_LENGTH && !mutation.isPending) {
        mutation.mutate(value);
      }
    },
    [mutation]
  );

  function pressKey(key: (typeof PAD_KEYS)[number]) {
    if (mutation.isPending) return;
    if (mutation.isError) mutation.reset();

    if (key === "clear") {
      setPin("");
      return;
    }
    if (key === "back") {
      setPin((p) => p.slice(0, -1));
      return;
    }
    setPin((p) => {
      const next = p.length < PIN_LENGTH ? p + key : p;
      submit(next);
      return next;
    });
  }

  if (user) {
    return <Navigate to="/" replace />;
  }

  return (
    <div
      className="flex min-h-screen items-center justify-center bg-warm-white bg-cover bg-center px-4"
      style={{
        backgroundImage: `radial-gradient(ellipse at center, rgba(15, 12, 8, 0.35) 0%, rgba(15, 12, 8, 0.55) 55%, rgba(10, 8, 5, 0.78) 100%), url(${loginBg})`,
      }}
    >
      {showPinPad ? (
        <div className="w-full max-w-lg animate-[fadeIn_0.3s_ease-out] rounded-2xl border border-white/30 bg-white/90 p-8 shadow-2xl backdrop-blur-md">
          <h1 className="text-center text-2xl font-semibold tracking-wide text-sage-green">BIT BLADI</h1>
          <p className="text-center text-sm text-muted-gold">بت بلدي</p>
          <div className="mx-auto my-3 h-px w-12 bg-muted-gold/50" />
          <p className="mb-4 text-center text-sm text-neutral-500">Enter your PIN</p>

          <div className="mb-4 flex justify-center gap-3" aria-live="polite" aria-label="PIN entry">
            {Array.from({ length: PIN_LENGTH }).map((_, i) => (
              <span
                key={i}
                className={`h-4 w-4 rounded-full border-2 border-sage-green transition-colors duration-150 ${
                  i < pin.length ? "bg-sage-green" : "bg-transparent"
                }`}
              />
            ))}
          </div>

          {mutation.isError && (
            <p className="mb-3 text-center text-sm text-red-600" role="alert">
              {mutation.error instanceof ApiError ? mutation.error.message : "Incorrect PIN. Try again."}
            </p>
          )}

          <div className="grid grid-cols-3 gap-2.5">
            {PAD_KEYS.map((key) => (
              <button
                key={key}
                type="button"
                onClick={() => pressKey(key)}
                disabled={mutation.isPending}
                aria-label={key === "back" ? "Backspace" : key === "clear" ? "Clear" : key}
                className="flex min-h-16 items-center justify-center rounded-lg border border-soft-sage bg-white/80 text-lg font-medium text-neutral-700 transition hover:border-sage-green hover:bg-white active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage-green disabled:opacity-50"
              >
                {key === "back" ? "⌫" : key === "clear" ? "C" : key}
              </button>
            ))}
          </div>

          {mutation.isPending && <p className="mt-3 text-center text-sm text-neutral-500">Signing in...</p>}

          <button
            type="button"
            onClick={() => {
              setPin("");
              mutation.reset();
              setShowPinPad(false);
            }}
            className="mt-4 w-full text-center text-sm text-neutral-500 underline decoration-soft-sage underline-offset-2 transition hover:text-sage-green"
          >
            Back
          </button>
        </div>
      ) : (
        <div className="flex animate-[fadeIn_0.3s_ease-out] flex-col items-center gap-4">
          <button
            type="button"
            onClick={() => setShowPinPad(true)}
            className="rounded-full border border-white/30 bg-white/90 px-12 py-4 text-lg font-semibold tracking-wide text-sage-green shadow-2xl backdrop-blur-md transition hover:bg-white hover:shadow-[0_0_30px_rgba(200,169,107,0.35)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage-green"
          >
            Login
          </button>
          <p className="text-xs tracking-[0.2em] text-white/80">بت بلدي · BIT BLADI</p>
        </div>
      )}
    </div>
  );
}
