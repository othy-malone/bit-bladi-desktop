/**
 * Canonical value unions for every "enum" column in the schema.
 *
 * The Prisma schema stores these as plain `String` columns because the
 * local-dev SQLite connector has no native enum type (see
 * prisma/schema.prisma header comment). These constants are the single
 * source of truth for the allowed values — the Zod schemas in
 * @bit-bladi/validation are built from them, so server and clients can
 * never drift from what the database actually accepts.
 */

// No "KITCHEN" role/account exists (product decision 2026-09-03, §7) — the
// kitchen has no screen or login, it only ever receives a printed KOT.
export const ROLES = ["OWNER", "MANAGER", "CASHIER", "WAITER"] as const;
export type Role = (typeof ROLES)[number];

export const TABLE_STATUSES = ["AVAILABLE", "OCCUPIED", "RESERVED", "NEEDS_ATTENTION"] as const;
export type TableStatus = (typeof TABLE_STATUSES)[number];

export const ORDER_STATUSES = [
  "DRAFT",
  "SUBMITTED",
  "PREPARING",
  "READY",
  "SERVED",
  "PARTIALLY_PAID",
  "PAID",
  "CANCEL_REQUESTED",
  "CANCELLED",
  "VOIDED",
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const KITCHEN_STATUSES = ["NEW", "PREPARING", "READY"] as const;
export type KitchenStatus = (typeof KITCHEN_STATUSES)[number];

// VOIDED: every order on the bill was cancelled after the bill was opened,
// leaving nothing owed — never mistaken for PAID (no money moved), and
// excluded from a cashier's pending-bills / paid-orders counts alike (see
// cancellationService.freeTableIfSessionFullyResolved).
export const BILL_STATUSES = ["OPEN", "PAID", "VOIDED"] as const;
export type BillStatus = (typeof BILL_STATUSES)[number];

export const PAYMENT_METHOD_CODES = ["CASH", "MPESA", "CARD"] as const;
export type PaymentMethodCode = (typeof PAYMENT_METHOD_CODES)[number];

export const DISCOUNT_TYPES = ["PERCENTAGE", "FIXED"] as const;
export type DiscountType = (typeof DISCOUNT_TYPES)[number];

export const CANCELLATION_STATUSES = ["PENDING", "APPROVED", "REJECTED"] as const;
export type CancellationStatus = (typeof CANCELLATION_STATUSES)[number];

export const INVENTORY_TX_TYPES = ["STOCK_IN", "STOCK_OUT", "ADJUSTMENT", "WASTAGE"] as const;
export type InventoryTxType = (typeof INVENTORY_TX_TYPES)[number];

// Which document type(s) a printer is assigned to handle. "ALL" is the
// one-printer-mode default — the restaurant's single physical printer takes
// both KOT and RECEIPT jobs. A second printer can later be added with a
// specific type (e.g. RECEIPT) so it's the only one asked for that document,
// without touching this list or any print/order code.
export const PRINTER_TYPES = ["KOT", "RECEIPT", "ALL"] as const;
export type PrinterType = (typeof PRINTER_TYPES)[number];

// NETWORK: a real Wi-Fi/Ethernet thermal printer, reached over raw TCP at
// ip:port. WINDOWS: any printer Windows already has installed under its
// own name — the only way to reach a USB or LPT printer, which has no
// network address at all (product decision 2026-09-07).
export const PRINTER_CONNECTION_TYPES = ["NETWORK", "WINDOWS"] as const;
export type PrinterConnectionType = (typeof PRINTER_CONNECTION_TYPES)[number];

export const PRINT_DOCUMENT_TYPES = ["KOT", "RECEIPT"] as const;
export type PrintDocumentType = (typeof PRINT_DOCUMENT_TYPES)[number];

export const SHIFT_STATUSES = ["OPEN", "CLOSED"] as const;
export type ShiftStatus = (typeof SHIFT_STATUSES)[number];

// Product decision 2026-09-07: exactly the same 3 methods as
// PAYMENT_METHOD_CODES — the business only ever moves money through Cash,
// M-Pesa, or Card, and every payment-balance figure on the dashboard
// (Payment Balances, Expected Cash) depends on that being a closed set.
// Existing historical Expense rows with the old "OTHER" value are left
// untouched in the database — this only stops new ones from being created.
export const EXPENSE_PAYMENT_METHODS = PAYMENT_METHOD_CODES;
export type ExpensePaymentMethod = PaymentMethodCode;

export const ANALYTICS_PERIODS = ["DAILY", "WEEKLY", "MONTHLY", "YEARLY"] as const;
export type AnalyticsPeriod = (typeof ANALYTICS_PERIODS)[number];

/** Permission matrix from docs/ARCHITECTURE.md §6 — enforced server-side by requireRole(). */
export const ROLE_PERMISSIONS = {
  CREATE_ORDER: ["OWNER", "MANAGER", "WAITER"],
  // Retrying a failed KOT print is done by whoever can create orders — there
  // is no kitchen screen/account to do it instead (§7, §9).
  RETRY_KOT_PRINT: ["OWNER", "MANAGER", "WAITER"],
  // Cashier-side only (product decision, 2026-09-06 — reverted the earlier
  // "waiter can also collect payment" decision): a waiter prints the bill
  // and hands it to the customer, who pays at the cashier. A waiter must
  // never be able to mark a bill paid or free up a table themselves.
  SETTLE_PAYMENT: ["OWNER", "MANAGER", "CASHIER"],
  // Deliberately narrower than SETTLE_PAYMENT — a cashier settles payment
  // but must not be able to reprint the pre-payment bill itself (product
  // decision, 2026-09-08: bill reprints are a manager-authorized exception,
  // always with a reason, distinct from the waiter's one silent first
  // print — see tableService.printBill).
  BILL_REPRINT: ["OWNER", "MANAGER"],
  // Cancellation is manager-side only (product decision, 2026-09-03) —
  // waiters/cashiers can no longer request one; a manager cancels directly.
  REQUEST_CANCELLATION: ["OWNER", "MANAGER"],
  DECIDE_CANCELLATION: ["OWNER", "MANAGER"],
  APPLY_DISCOUNT: ["OWNER", "MANAGER"],
  MANAGE_MENU: ["OWNER", "MANAGER"],
  MANAGE_USERS: ["OWNER", "MANAGER"],
  MANAGE_BUSINESS_DAY: ["OWNER", "MANAGER"],
  MANAGE_PRINTERS: ["OWNER", "MANAGER"],
  // The restaurant's name/phone/address/hours/socials shown on receipts and
  // reports — editable, not just seeded once and left alone forever.
  MANAGE_SETTINGS: ["OWNER", "MANAGER"],
  // A manual "Backup Now" plus whatever triggers it automatically — same
  // audience as the other MANAGE_* operational permissions.
  MANAGE_BACKUP: ["OWNER", "MANAGER"],
  VIEW_REPORTS: ["OWNER", "MANAGER"],
  // The financial dashboard (sales analytics, expenses, cash withdrawals,
  // cash balance) — product decision 2026-09-07: manager/owner only, a
  // waiter has no access at all and a cashier only via VIEW_DAILY_SALES's
  // narrower today-only figures, never the full dashboard.
  VIEW_FINANCIALS: ["OWNER", "MANAGER"],
  MANAGE_EXPENSES: ["OWNER", "MANAGER"],
  MANAGE_CASH_WITHDRAWALS: ["OWNER", "MANAGER"],
  // Narrower than VIEW_REPORTS on purpose: a cashier can see today's sales
  // total/transactions/payment breakdown, but not staff performance,
  // product-level, or cancellation reports (still manager/owner-only).
  VIEW_DAILY_SALES: ["OWNER", "MANAGER", "CASHIER"],
  // Opening/normal-closing a shift is a cashier running their own till —
  // owner/manager never get an "Open Shift" prompt for themselves. They
  // still view any shift (VIEW_SHIFT) and can force-close one (OVERRIDE_SHIFT).
  RUN_SHIFT: ["CASHIER"],
  // Viewing a shift's balance/pending-bills/report — a cashier views their
  // OWN shift only (shiftService enforces that), owner/manager view any.
  VIEW_SHIFT: ["OWNER", "MANAGER", "CASHIER"],
  // Force-closing a shift that isn't balanced, or that still has pending
  // bills, is manager/owner-only and always requires a reason (§ security rule).
  OVERRIDE_SHIFT: ["OWNER", "MANAGER"],
  // Owner-only, deliberately narrower than the other MANAGE_* permissions
  // (which are OWNER+MANAGER) — adding/removing tables changes the
  // restaurant's floor plan, not day-to-day operations.
  MANAGE_TABLES: ["OWNER"],
  // Stock items and stock movements (in/out/adjustment/wastage) — product
  // decision: only Owner/Manager manage stock, same audience as the other
  // back-office MANAGE_* permissions. No WAITER/CASHIER access at all.
  MANAGE_INVENTORY: ["OWNER", "MANAGER"],
  // Reversing an already-recorded payment is a correction of a real
  // financial transaction, not routine cashier work — same audience as
  // BILL_REPRINT/APPLY_DISCOUNT/DECIDE_CANCELLATION.
  VOID_PAYMENT: ["OWNER", "MANAGER"],
} as const satisfies Record<string, readonly Role[]>;

export type Permission = keyof typeof ROLE_PERMISSIONS;

/** Client-side convenience for `ROLE_PERMISSIONS[permission].includes(role)` — the actual enforcement is always server-side (requireRole()). */
export function hasPermission(role: Role | undefined, permission: Permission): boolean {
  if (!role) return false;
  return (ROLE_PERMISSIONS[permission] as readonly Role[]).includes(role);
}
