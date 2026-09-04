import type { ReactNode } from "react";
import { Button } from "@bit-bladi/ui";
import { useAuth } from "../lib/AuthContext";

/** Minimal chrome shared by every authenticated POS screen — one job per screen, no nav clutter (§2). */
export function StaffHeader({ children }: { children?: ReactNode }) {
  const { user, logout } = useAuth();

  return (
    <header className="flex items-center justify-between border-b border-soft-sage bg-white px-4 py-3">
      <div className="flex items-center gap-3">
        <span className="font-semibold text-sage-green">BIT BLADI</span>
        {children}
      </div>
      <div className="flex items-center gap-3 text-sm text-neutral-600">
        <span>
          {user?.name} · {user?.role}
        </span>
        <Button variant="ghost" onClick={() => logout()}>
          Log out
        </Button>
      </div>
    </header>
  );
}
