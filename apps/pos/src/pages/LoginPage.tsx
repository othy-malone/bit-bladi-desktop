import { useCallback, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import { hasPermission } from "@bit-bladi/types";
import type { PublicUser } from "@bit-bladi/types";
import { getLastSessionUserId, useAuth } from "../lib/AuthContext";
import { ApiError, NetworkError } from "../lib/apiClient";
import loginBg from "../assets/login-bg-restaurant.jpg";

// MANUAL REGRESSION CHECK (apps/pos has no frontend test runner yet -- this
// is the QA step until one exists): log in as a cashier/waiter, open a
// table's order screen (a cashier/waiter-only page), leave that session's
// access token expired long enough to force a real involuntary logout on
// this page (or just use the explicit Log out button), then immediately log
// in as a manager/owner. Expect: the manager dashboard shows immediately,
// never the previous person's cashier/waiter screen. This exercises both
// halves of the fix -- StaffHeader's explicit-logout path (never stashes
// `from` at all) and canReturnToPath's same-user check (a stashed `from`
// from an involuntary expiry is only honored for the same person logging
// back in, never a different one).
const PIN_LENGTH = 4;
const PAD_KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "clear", "0", "back"] as const;

// RequireAuth remembers whatever page bounced someone to the login screen
// (an involuntary session expiry mid-shift -- an explicit Log out never
// stashes `from` at all, see StaffHeader) so that same person can pick back
// up where they left off after logging back in. But this is a shared PIN
// terminal: the *next* login is very often a completely different staff
// member, and that stashed page belongs to whoever was there before, not
// them. Two independent checks, both required:
//   1. Same person: the id logging in now must match getLastSessionUserId()
//      (recorded by AuthContext.clearSession right before the previous
//      session was torn down). A different person always goes home ("/"),
//      full stop, regardless of role or permissions.
//   2. Even for the same person, mirror the role checks the routes enforce
//      server-side (ROLE_PERMISSIONS) -- covers the rarer case where their
//      own role was changed by an admin between the two logins.
function canReturnToPath(loggedInUser: PublicUser, path: string): boolean {
  if (loggedInUser.id !== getLastSessionUserId()) {
    return false;
  }
  if (path.startsWith("/manager")) {
    return hasPermission(loggedInUser.role, "VIEW_REPORTS");
  }
  if (path.startsWith("/bills/")) {
    return hasPermission(loggedInUser.role, "SETTLE_PAYMENT");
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
      const redirectTo = from && canReturnToPath(loggedInUser, from) ? from : "/";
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
          <p className="text-center text-sm text-burgundy">بت بلدي</p>
          <div className="mx-auto my-3 h-px w-12 bg-burgundy/50" />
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
              {mutation.error instanceof NetworkError
                ? "Can't reach the server. Is the app still starting up?"
                : mutation.error instanceof ApiError
                  ? mutation.error.message
                  : "Incorrect PIN. Try again."}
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
                className="flex min-h-16 items-center justify-center rounded-lg border border-soft-sage bg-white/80 shadow-sm text-lg font-medium text-neutral-700 transition hover:border-sage-green hover:bg-white active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage-green disabled:opacity-50"
              >
                {key === "back" ? "Del" : key === "clear" ? "C" : key}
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
