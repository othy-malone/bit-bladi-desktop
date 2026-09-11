import { Link } from "react-router-dom";
import { hasPermission } from "@bit-bladi/types";
import { useAuth } from "../lib/AuthContext";
import { useBusinessDayStatusQuery } from "../lib/queries";
import { useBackupStatusQuery } from "../lib/managerQueries";

function describeDuration(hours: number) {
  if (hours >= 48) return `${Math.floor(hours / 24)} days`;
  const whole = Math.max(1, Math.floor(hours));
  return `${whole} hour${whole === 1 ? "" : "s"}`;
}

/**
 * Every screen, every role (production hardening H1): whether the business
 * day is open, and a clear warning once it has been open unusually long —
 * closing it is what counts the cash, freezes the day's totals and makes an
 * end-of-day backup. Never closes anything by itself.
 */
export function BusinessDayBanner() {
  const { user } = useAuth();
  const status = useBusinessDayStatusQuery(Boolean(user));
  const canManage = hasPermission(user?.role, "MANAGE_BUSINESS_DAY");
  const s = status.data;
  if (!s) return null;

  if (!s.isOpen) {
    return (
      <div className="border-b border-amber-200 bg-amber-50 px-5 py-2 text-sm text-amber-900" role="status">
        No business day is open, so orders can't be taken yet.{" "}
        {canManage ? (
          <Link to="/manager" className="font-medium underline">
            Open the day on the Dashboard
          </Link>
        ) : (
          "Ask a manager to open the day."
        )}
      </div>
    );
  }

  if (!s.isOverdue || !s.openedAt) return null;

  return (
    <div className="border-b border-amber-300 bg-amber-100 px-5 py-2 text-sm text-amber-900" role="alert">
      <span className="font-semibold">This business day has been open for {describeDuration(s.hoursOpen ?? 0)}</span>{" "}
      (since {new Date(s.openedAt).toLocaleString()}).{" "}
      {canManage ? (
        <>
          <Link to="/manager" className="font-medium underline">
            Close the day on the Dashboard
          </Link>{" "}
          to count the cash and make the end-of-day backup.
        </>
      ) : (
        "A manager should close the day."
      )}
    </div>
  );
}

/** Managers only: backups have stopped working, or the off-PC copy is failing. */
export function BackupAlert() {
  const { user } = useAuth();
  const canManage = hasPermission(user?.role, "MANAGE_BACKUP");
  const status = useBackupStatusQuery(canManage);
  const s = status.data;
  if (!canManage || !s) return null;
  const copyFailed = s.lastSuccess?.copyStatus === "FAILED";
  if (!s.isOverdue && !copyFailed) return null;

  return (
    <div className="border-b border-red-200 bg-red-50 px-5 py-2 text-sm text-red-800" role="alert">
      {s.isOverdue
        ? "No successful backup in over a day."
        : "The last backup could not be copied to the backup folder (is the USB drive plugged in?)."}{" "}
      <Link to="/manager/settings" className="font-medium underline">
        See Backups in Settings
      </Link>
    </div>
  );
}
