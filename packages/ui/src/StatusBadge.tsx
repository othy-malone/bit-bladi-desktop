export type StatusTone = "success" | "warning" | "info" | "danger" | "neutral";

const toneClasses: Record<StatusTone, string> = {
  success: "bg-emerald-100 text-emerald-800",
  warning: "bg-amber-100 text-amber-800",
  info: "bg-sky-100 text-sky-800",
  danger: "bg-red-100 text-red-800",
  neutral: "bg-soft-sage/60 text-neutral-800",
};

/** Maps every status value used across the system (§3 semantic statuses) to a tone. */
export const STATUS_TONE_MAP: Record<string, StatusTone> = {
  AVAILABLE: "success",
  OCCUPIED: "warning",
  RESERVED: "info",
  NEEDS_ATTENTION: "danger",
  DRAFT: "neutral",
  SUBMITTED: "info",
  PREPARING: "warning",
  READY: "success",
  SERVED: "success",
  PARTIALLY_PAID: "warning",
  PAID: "success",
  CANCEL_REQUESTED: "danger",
  CANCELLED: "danger",
  VOIDED: "danger",
  PENDING: "warning",
  APPROVED: "success",
  REJECTED: "danger",
  NEW: "info",
  OPEN: "info",
};

function toLabel(status: string): string {
  return status
    .split("_")
    .map((word) => word.charAt(0) + word.slice(1).toLowerCase())
    .join(" ");
}

export interface StatusBadgeProps {
  status: string;
  tone?: StatusTone;
}

export function StatusBadge({ status, tone }: StatusBadgeProps) {
  const resolvedTone = tone ?? STATUS_TONE_MAP[status] ?? "neutral";
  return (
    <span
      className={`inline-flex items-center rounded-full px-2.5 py-1 text-xs font-semibold ${toneClasses[resolvedTone]}`}
    >
      {toLabel(status)}
    </span>
  );
}
