import { useCallback, useEffect, useState } from "react";
import type { ReactNode } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import { hasPermission } from "@bit-bladi/types";
import type { PublicUser, SetupStatusDto } from "@bit-bladi/types";
import { PIN_MAX_LENGTH, PIN_MIN_LENGTH, pinPolicyError } from "@bit-bladi/validation";
import { getLastSessionUserId, useAuth } from "../lib/AuthContext";
import { ApiError, NetworkError, apiRequest } from "../lib/apiClient";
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
const PAD_KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "clear", "0", "back"] as const;
type PadKey = (typeof PAD_KEYS)[number];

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

// The POS service (in the desktop app, the server the app starts alongside
// itself) needs a few seconds to start — up to a minute on a cold start,
// e.g. right after the computer is switched on or the POS is updated, while
// Windows scans its files — but this screen appears almost at once. Staff
// typing a PIN into that gap only ever got "Can't reach the POS service".
// So the PIN pad waits until the service answers, and shows that it is
// starting meanwhile. Any HTTP answer counts: only "no connection at all"
// means not ready.
const SLOW_START_MS = 90_000;
// Once reached in this window, a later visit to the login screen (after a
// Log out) starts straight at the PIN pad instead of flashing the card.
let serviceSeenReachable = false;

function useServiceReachable() {
  const [reachable, setReachable] = useState(serviceSeenReachable);
  const [waitingSince, setWaitingSince] = useState(() => Date.now());

  useEffect(() => {
    if (reachable) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = async () => {
      try {
        await apiRequest("/health");
      } catch (err) {
        if (err instanceof NetworkError) {
          if (!cancelled) timer = setTimeout(check, 1000);
          return;
        }
      }
      serviceSeenReachable = true;
      if (!cancelled) setReachable(true);
    };
    check();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [reachable]);

  const markUnreachable = useCallback(() => {
    serviceSeenReachable = false;
    setWaitingSince(Date.now());
    setReachable(false);
  }, []);

  return { reachable, waitingSince, markUnreachable };
}

function ServiceStartingCard() {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), SLOW_START_MS);
    return () => clearTimeout(timer);
  }, []);

  return (
    <div
      className="w-full max-w-lg animate-[fadeIn_0.3s_ease-out] rounded-2xl border border-white/30 bg-white/90 p-8 text-center shadow-2xl backdrop-blur-md"
      role="status"
      aria-live="polite"
    >
      <Brand />
      <div className="mx-auto mb-4 h-8 w-8 animate-spin rounded-full border-4 border-soft-sage border-t-sage-green" />
      <p className="text-lg font-semibold text-neutral-800">Starting the POS...</p>
      {slow ? (
        <p className="mt-2 text-sm text-neutral-600">
          This is taking longer than usual. If this screen is still here in a few minutes, close the POS and
          open it again.
        </p>
      ) : (
        <p className="mt-2 text-sm text-neutral-600">
          This takes a few seconds, or up to a minute just after the computer is switched on. Sign-in opens by
          itself.
        </p>
      )}
    </div>
  );
}

function formatCountdown(seconds: number) {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function LoginBackground({ children }: { children: ReactNode }) {
  return (
    <div
      className="flex min-h-screen items-center justify-center bg-warm-white bg-cover bg-center px-4"
      style={{
        backgroundImage: `radial-gradient(ellipse at center, rgba(15, 12, 8, 0.35) 0%, rgba(15, 12, 8, 0.55) 55%, rgba(10, 8, 5, 0.78) 100%), url(${loginBg})`,
      }}
    >
      {children}
    </div>
  );
}

function Brand() {
  return (
    <>
      <h1 className="text-center text-2xl font-semibold tracking-wide text-sage-green">BIT BLADI</h1>
      <p className="text-center text-sm text-burgundy">بت بلدي</p>
      <div className="mx-auto my-3 h-px w-12 bg-burgundy/50" />
    </>
  );
}

/**
 * PIN sign-in. PINs are 4 to 6 digits (owners and managers use 6), so the
 * pad no longer signs in by itself after the 4th digit — staff press
 * "Sign in" (or Enter on a keyboard) when they've typed their PIN.
 */
function PinSignIn({ onServiceUnreachable }: { onServiceUnreachable: () => void }) {
  const { login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [pin, setPin] = useState("");
  const [showPinPad, setShowPinPad] = useState(false);
  const [lockedUntil, setLockedUntil] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const mutation = useMutation({
    mutationFn: (value: string) => login(value),
    onSuccess: (loggedInUser) => {
      const from = (location.state as { from?: string } | null)?.from;
      const redirectTo = from && canReturnToPath(loggedInUser, from) ? from : "/";
      navigate(redirectTo, { replace: true });
    },
    onError: (error) => {
      setPin("");
      // The service went away (or was never up): wait for it again rather
      // than leave staff retrying a PIN that cannot get through.
      if (error instanceof NetworkError) {
        onServiceUnreachable();
        return;
      }
      // Too many wrong PINs: the server says how long sign-in is paused.
      if (error instanceof ApiError && error.code === "RATE_LIMITED") {
        const seconds = Number(error.details?.retryAfterSeconds ?? 900);
        setNow(Date.now());
        setLockedUntil(Date.now() + seconds * 1000);
      }
    },
  });

  useEffect(() => {
    if (!lockedUntil) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [lockedUntil]);

  const secondsLeft = lockedUntil ? Math.max(0, Math.ceil((lockedUntil - now) / 1000)) : 0;
  const isLocked = secondsLeft > 0;

  useEffect(() => {
    if (lockedUntil && !isLocked) {
      setLockedUntil(null);
      mutation.reset();
    }
  }, [lockedUntil, isLocked, mutation]);

  const canSubmit = pin.length >= PIN_MIN_LENGTH && !mutation.isPending && !isLocked;

  const submit = useCallback(() => {
    if (canSubmit) mutation.mutate(pin);
  }, [canSubmit, mutation, pin]);

  const pressKey = useCallback(
    (key: PadKey) => {
      if (mutation.isPending || isLocked) return;
      if (mutation.isError) mutation.reset();
      if (key === "clear") {
        setPin("");
        return;
      }
      if (key === "back") {
        setPin((p) => p.slice(0, -1));
        return;
      }
      setPin((p) => (p.length < PIN_MAX_LENGTH ? p + key : p));
    },
    [mutation, isLocked]
  );

  // A keyboard works too (desktop terminals): digits, Backspace, Esc, Enter.
  useEffect(() => {
    if (!showPinPad) return;
    function onKeyDown(event: KeyboardEvent) {
      if (/^\d$/.test(event.key)) pressKey(event.key as PadKey);
      else if (event.key === "Backspace") pressKey("back");
      else if (event.key === "Escape") pressKey("clear");
      else if (event.key === "Enter") submit();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showPinPad, pressKey, submit]);

  if (!showPinPad) {
    return (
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
    );
  }

  return (
    <div className="w-full max-w-lg animate-[fadeIn_0.3s_ease-out] rounded-2xl border border-white/30 bg-white/90 p-8 shadow-2xl backdrop-blur-md">
      <Brand />
      <p className="mb-4 text-center text-sm text-neutral-500">Enter your PIN</p>

      <div className="mb-4 flex justify-center gap-3" aria-live="polite" aria-label="PIN entry">
        {Array.from({ length: Math.max(PIN_MIN_LENGTH, pin.length) }).map((_, i) => (
          <span
            key={i}
            className={`h-4 w-4 rounded-full border-2 border-sage-green transition-colors duration-150 ${
              i < pin.length ? "bg-sage-green" : "bg-transparent"
            }`}
          />
        ))}
      </div>

      {isLocked ? (
        <p className="mb-3 text-center text-sm text-red-600" role="alert">
          Too many incorrect PINs. Sign-in is paused. Try again in {formatCountdown(secondsLeft)}.
        </p>
      ) : (
        mutation.isError && (
          <p className="mb-3 text-center text-sm text-red-600" role="alert">
            {mutation.error instanceof NetworkError
              ? "Can't reach the POS service. Is the app still starting up?"
              : mutation.error instanceof ApiError
                ? mutation.error.message
                : "Incorrect PIN. Try again."}
          </p>
        )
      )}

      <div className="grid grid-cols-3 gap-2.5">
        {PAD_KEYS.map((key) => (
          <button
            key={key}
            type="button"
            onClick={() => pressKey(key)}
            disabled={mutation.isPending || isLocked}
            aria-label={key === "back" ? "Backspace" : key === "clear" ? "Clear" : key}
            className="flex min-h-16 items-center justify-center rounded-lg border border-soft-sage bg-white/80 shadow-sm text-lg font-medium text-neutral-700 transition hover:border-sage-green hover:bg-white active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage-green disabled:opacity-50"
          >
            {key === "back" ? "Del" : key === "clear" ? "C" : key}
          </button>
        ))}
      </div>

      <button
        type="button"
        onClick={submit}
        disabled={!canSubmit}
        className="mt-3 min-h-14 w-full rounded-lg bg-sage-green text-lg font-semibold text-white shadow-sm transition hover:opacity-90 active:scale-[0.99] disabled:opacity-40"
      >
        {mutation.isPending ? "Signing in..." : "Sign in"}
      </button>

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
  );
}

/**
 * First launch of a brand-new install (no accounts at all): the Owner creates
 * their own account here and chooses the PIN. Nothing is generated, shown
 * afterwards or written to any file.
 */
function SetupOwnerCard() {
  const { setupOwner } = useAuth();
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [pin, setPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");

  const mutation = useMutation({
    mutationFn: () => setupOwner(name.trim(), pin),
    onSuccess: () => navigate("/", { replace: true }),
  });

  const policyError = pin.length > 0 ? pinPolicyError(pin, "OWNER") : null;
  const mismatch = confirmPin.length > 0 && confirmPin !== pin;
  const canSubmit = name.trim().length > 0 && pin.length > 0 && !policyError && confirmPin === pin && !mutation.isPending;
  const digits = (value: string) => value.replace(/\D/g, "").slice(0, PIN_MAX_LENGTH);
  const inputClass =
    "min-h-11 w-full rounded-lg border border-soft-sage bg-white px-3 py-2 focus:outline-none focus:ring-2 focus:ring-sage-green";

  return (
    <form
      className="w-full max-w-md rounded-2xl border border-white/30 bg-white/95 p-8 shadow-2xl"
      onSubmit={(e) => {
        e.preventDefault();
        if (canSubmit) mutation.mutate();
      }}
    >
      <Brand />
      <h2 className="text-center text-lg font-semibold text-neutral-800">Set up this POS</h2>
      <p className="mt-1 text-center text-sm text-neutral-600">
        Create the Owner account. Choose a 6-digit PIN that only you know. It is never shown again or saved
        anywhere readable, so remember it.
      </p>

      <label className="mt-5 block text-sm font-medium text-neutral-700">
        Your name
        <input value={name} onChange={(e) => setName(e.target.value)} className={inputClass} aria-label="Owner name" />
      </label>
      <label className="mt-3 block text-sm font-medium text-neutral-700">
        PIN (6 digits)
        <input
          type="password"
          inputMode="numeric"
          autoComplete="off"
          value={pin}
          onChange={(e) => setPin(digits(e.target.value))}
          className={inputClass}
          aria-label="Owner PIN"
        />
      </label>
      <label className="mt-3 block text-sm font-medium text-neutral-700">
        PIN again
        <input
          type="password"
          inputMode="numeric"
          autoComplete="off"
          value={confirmPin}
          onChange={(e) => setConfirmPin(digits(e.target.value))}
          className={inputClass}
          aria-label="Confirm Owner PIN"
        />
      </label>

      {policyError && <p className="mt-3 text-sm text-red-700">{policyError}</p>}
      {mismatch && <p className="mt-3 text-sm text-red-700">The two PINs don't match.</p>}
      {mutation.isError && (
        <p className="mt-3 text-sm text-red-700" role="alert">
          {mutation.error instanceof ApiError ? mutation.error.message : "Couldn't create the account. Try again."}
        </p>
      )}

      <button
        type="submit"
        disabled={!canSubmit}
        className="mt-5 min-h-12 w-full rounded-lg bg-sage-green text-base font-semibold text-white transition hover:opacity-90 disabled:opacity-50"
      >
        {mutation.isPending ? "Creating..." : "Create Owner account"}
      </button>
    </form>
  );
}

export function LoginPage() {
  const { user } = useAuth();
  const service = useServiceReachable();
  const setupStatus = useQuery({
    queryKey: ["auth", "setup-status"],
    queryFn: () => apiRequest<SetupStatusDto>("/auth/setup-status"),
    // Asked only once the service answers — asked earlier, it failed during
    // startup and a brand-new install showed the PIN pad instead of setup.
    enabled: service.reachable,
    retry: 2,
    staleTime: Infinity,
  });

  if (user) {
    return <Navigate to="/" replace />;
  }

  if (!service.reachable) {
    return (
      <LoginBackground>
        <ServiceStartingCard key={service.waitingSince} />
      </LoginBackground>
    );
  }

  return (
    <LoginBackground>
      {setupStatus.data?.needsSetup ? (
        <SetupOwnerCard />
      ) : (
        <PinSignIn onServiceUnreachable={service.markUnreachable} />
      )}
    </LoginBackground>
  );
}
