import type { ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { Button } from "@bit-bladi/ui";
import { useAuth } from "../lib/AuthContext";

/**
 * Minimal chrome shared by every authenticated POS screen — one job per
 * screen, no nav clutter (§2). `backTo` is a real route, not browser
 * history: every screen that sets it always has exactly one true parent
 * (e.g. a table's order/bill always comes from the tables grid), so
 * navigating there directly is more reliable than `navigate(-1)`, which
 * would break on a refreshed or deep-linked page with no history entry.
 * Omit `backTo` on a screen with no single parent (a role's own home
 * screen, or a manager's tab pages, which already have the persistent
 * tab bar as their own "back").
 */
export function StaffHeader({ children, backTo }: { children?: ReactNode; backTo?: string }) {
  const { user, logout } = useAuth();
  const navigate = useNavigate();

  return (
    <header className="flex items-center justify-between border-b border-soft-sage bg-white px-4 py-3">
      <div className="flex items-center gap-3">
        {backTo && (
          <button
            onClick={() => navigate(backTo)}
            aria-label="Back"
            className="flex min-h-11 items-center gap-1 rounded-lg px-2 -ml-2 text-sm font-medium text-neutral-600 transition hover:bg-black/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage-green"
          >
            <span aria-hidden="true">←</span> Back
          </button>
        )}
        <span className="font-semibold text-sage-green">BIT BLADI</span>
        {children}
      </div>
      <div className="flex items-center gap-3 text-sm text-neutral-600">
        <span>
          {user?.name} · {user?.role}
        </span>
        <Button
          variant="ghost"
          onClick={() => {
            // This is a shared terminal — a different person likely logs in
            // next. Navigate to a clean /login *before* clearing the
            // session, so RequireAuth never gets a chance to stash this
            // page as `state.from` (that "return to where you were" is
            // still correct for an involuntary session expiry — see
            // LoginPage's canReturnToPath — just not for an explicit log
            // out, where the next login should always land on that
            // person's own role home, not the previous person's page).
            navigate("/login", { replace: true });
            logout();
          }}
        >
          Log out
        </Button>
      </div>
    </header>
  );
}
