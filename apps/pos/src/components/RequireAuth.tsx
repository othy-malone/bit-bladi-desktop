import type { ReactNode } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { useAuth } from "../lib/AuthContext";
import { ChangePinScreen } from "./ChangePinScreen";

export function RequireAuth({ children }: { children: ReactNode }) {
  const { user, isLoading } = useAuth();
  const location = useLocation();

  if (isLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-warm-white text-neutral-500">
        Loading...
      </div>
    );
  }

  if (!user) {
    return <Navigate to="/login" state={{ from: location.pathname }} replace />;
  }

  // Until a new PIN is chosen, this is the only screen — the server refuses
  // everything else for this session anyway (middleware/auth.ts).
  if (user.mustChangePin) {
    return <ChangePinScreen />;
  }

  return <>{children}</>;
}
