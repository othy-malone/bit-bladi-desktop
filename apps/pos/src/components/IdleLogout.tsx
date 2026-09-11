import { useCallback, useEffect, useRef, useState } from "react";
import { useIsMutating } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../lib/AuthContext";
import { useRestaurantSettingsQuery } from "../lib/managerQueries";

const WARNING_SECONDS = 60;
const ACTIVITY_EVENTS = ["pointerdown", "keydown", "touchstart", "wheel", "mousemove"] as const;

/**
 * Shared terminal (production hardening M4): after Settings → "sign out after
 * this many idle minutes" with no touch, click or key, the POS signs out, so
 * the next person can't carry on as whoever walked away.
 *
 *  - A warning with a countdown appears a minute before; any touch or key,
 *    or "Stay signed in", cancels it.
 *  - Nobody is signed out while something is still being saved (an order,
 *    a payment) — it waits for that to finish first.
 *  - Work isn't lost: the table screen keeps an unsent cart for the same
 *    person at the same table (TableOrderPage).
 */
export function IdleLogout() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const settings = useRestaurantSettingsQuery();
  const saving = useIsMutating() > 0;
  const idleMs = (settings.data?.idleLogoutMinutes ?? 15) * 60_000;
  const lastActivity = useRef(Date.now());
  const [now, setNow] = useState(() => Date.now());

  const markActive = useCallback(() => {
    lastActivity.current = Date.now();
  }, []);

  useEffect(() => {
    for (const event of ACTIVITY_EVENTS) window.addEventListener(event, markActive, { passive: true });
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      for (const event of ACTIVITY_EVENTS) window.removeEventListener(event, markActive);
      clearInterval(tick);
    };
  }, [markActive]);

  const secondsLeft = Math.max(0, Math.ceil((idleMs - (now - lastActivity.current)) / 1000));
  // A minute's warning — or half the idle time when that is shorter, so a
  // very short setting doesn't show the warning the whole time.
  const warningSeconds = Math.min(WARNING_SECONDS, Math.floor(idleMs / 2000));

  useEffect(() => {
    if (!user || secondsLeft > 0 || saving) return;
    navigate("/login", { replace: true });
    void logout();
  }, [user, secondsLeft, saving, navigate, logout]);

  if (!user || secondsLeft > warningSeconds) return null;

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 px-4 print:hidden" role="alertdialog" aria-label="Signing out soon">
      <div className="w-full max-w-sm rounded-2xl bg-white p-6 text-center shadow-2xl">
        <p className="text-lg font-semibold text-neutral-800">Still there, {user.name}?</p>
        <p className="mt-2 text-sm text-neutral-600">
          {saving
            ? "Finishing what you were saving, then signing out."
            : `You'll be signed out in ${secondsLeft} second${secondsLeft === 1 ? "" : "s"} so the next person can't use your account.`}
        </p>
        <button
          onClick={markActive}
          className="mt-5 min-h-12 w-full rounded-lg bg-sage-green text-base font-semibold text-white transition hover:opacity-90"
        >
          Stay signed in
        </button>
      </div>
    </div>
  );
}
