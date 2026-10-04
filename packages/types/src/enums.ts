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

// A title shown in place of the role (product decision 2026-10-04): a
// WAITRESS is a WAITER — identical permissions, orders, bills and reports —
// named for a woman. Only a WAITER can carry it.
export const STAFF_TITLES = ["WAITRESS"] as const;
export type StaffTitle = (typeof STAFF_TITLES)[number];

/** The word shown for someone's job: their title if they have one, otherwise their role. */
export function staffRoleLabel(role: string, title?: string | null): string {
  return title ?? role;
}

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

// ONLINE (2026-09-18, added with Online ordering) is money the customer
// already paid on a delivery platform before the order reached this POS. It
// is a real sale — it belongs in revenue, the business day and every sales
// report — but no cash, M-Pesa or card settlement ever arrives at the
// counter for it, so it is deliberately NOT one of the reconciliation rails
// (see domain/paymentRails.ts): counting it there would make a cashier's
// drawer look short by exactly the online total.
export const PAYMENT_METHOD_CODES = ["CASH", "MPESA", "CARD", "ONLINE"] as const;
export type PaymentMethodCode = (typeof PAYMENT_METHOD_CODES)[number];

/**
 * What each payment method is called wherever one is shown to a person — the
 * receipt, the dashboard breakdown, the online-payments report. Kept beside
 * the codes so a new method can never be added without a label, and so the
 * server and the POS can't drift into calling the same method two things.
 * Matches the labels the methods are seeded with.
 */
export const PAYMENT_METHOD_LABELS: Record<PaymentMethodCode, string> = {
  CASH: "Cash",
  MPESA: "M-Pesa",
  CARD: "Card",
  ONLINE: "Paid Online",
};

/**
 * The methods money is actually *held* in and moved out of: the three rails
 * a cashier counts at close and a manager spends from. ONLINE is excluded
 * on purpose — there is no "online drawer" to pay an expense out of or to
 * count at shift close.
 */
export const DRAWER_PAYMENT_METHOD_CODES = ["CASH", "MPESA", "CARD"] as const;
export type DrawerPaymentMethodCode = (typeof DRAWER_PAYMENT_METHOD_CODES)[number];

/**
 * The counted figure each reconciliation rail is settled against — the one
 * place the rail keys and the CashierShift count columns are tied together
 * (§ online settlement, 2026-09-19).
 *
 * Every list of counted fields derives from this: the close-preview query
 * whitelist in shiftController, ShiftCounts in the POS, and the rail→input
 * mapping on both the cashier's ShiftPage and the manager's override form.
 * It lives here rather than in the server's paymentRails because the POS
 * needs the same mapping and had drifted from it twice — adding
 * MPESA_ONLINE to one copy of the map and not the other silently dropped
 * the cashier's count and left the shift unclosable.
 *
 * PaymentRail["key"] is typed from this, so a new rail will not compile
 * until it has a counted column here.
 */
export const SHIFT_COUNT_FIELD_BY_RAIL = {
  CASH: "cashCounted",
  MPESA_PAYBILL: "mpesaPaybillCounted",
  MPESA_SEND_MONEY: "mpesaSendMoneyCounted",
  MPESA_POCHI: "mpesaPochiCounted",
  MPESA_ONLINE: "mpesaOnlineCounted",
  CARD: "cardCounted",
} as const;

export type ShiftRailKey = keyof typeof SHIFT_COUNT_FIELD_BY_RAIL;
export type ShiftCountField = (typeof SHIFT_COUNT_FIELD_BY_RAIL)[ShiftRailKey];

/** Every counted field, for the callers that need the list rather than the mapping. */
export const SHIFT_COUNT_FIELDS = Object.values(SHIFT_COUNT_FIELD_BY_RAIL) as readonly ShiftCountField[];

/**
 * How an order reached the restaurant. DINE_IN is every table that existed
 * before this was added, which is why it is the column default — no
 * historical row changes meaning.
 *
 * There are exactly two, and "take away" is deliberately not one of them
 * (product decision 2026-09-18). A takeaway is a dine-in-style sale of a
 * different product: the restaurant adds "Take Away Chicken", "Take Away
 * Packaging" and so on through Menu Management, priced like any other dish.
 * Those are ordinary menu items on an ordinary order — they need no order
 * type, no session rules and no report category of their own, and they
 * already flow through the KOT, bill, receipt, stock and reconciliation
 * exactly like every other item.
 */
export const ORDER_TYPES = ["DINE_IN", "ONLINE"] as const;
export type OrderType = (typeof ORDER_TYPES)[number];

/** Floor-grid / report label for each order type. */
export const ORDER_TYPE_LABELS: Record<OrderType, string> = {
  DINE_IN: "Dine-In",
  ONLINE: "Online",
};

/**
 * How an online order was settled at the counter (§ online settlement,
 * 2026-09-19). These are Payment.channel values on the ORDINARY Cash,
 * M-Pesa and Card methods — not methods of their own — which is the whole
 * point: money from an online order lands in the same Cash/M-Pesa/Card
 * account as everything else, because every total groups by methodCode and
 * has no idea the order came from the Online tile. There is deliberately no
 * separate financial "Online" account.
 *
 * The channel is what the receipt, the bill screen and the payment history
 * show (`payment.channel ?? method.label`), so a line reads "Online Cash"
 * while its money sits in Cash — exactly how the three M-Pesa channels
 * already work.
 *
 * "Paid Online" is NOT here. It is a payment state for an order the delivery
 * platform already collected for, never one of the buttons a cashier picks
 * when taking money at settlement.
 */
export const ONLINE_PAYMENT_CHANNELS = {
  CASH: "Online Cash",
  MPESA: "Online M-Pesa",
  CARD: "Online Card",
} as const satisfies Record<DrawerPaymentMethodCode, string>;

/**
 * The RestaurantTable.number of the one controlled pseudo-table that
 * carries online orders. It prints as "Table:" on the KOT, bill and
 * receipt, so it stays short and pure ASCII (§ printing encoding).
 */
export const ONLINE_TABLE_NUMBER = "ONLINE";

export const DISCOUNT_TYPES = ["PERCENTAGE", "FIXED"] as const;
export type DiscountType = (typeof DISCOUNT_TYPES)[number];

export const CANCELLATION_STATUSES = ["PENDING", "APPROVED", "REJECTED"] as const;
export type CancellationStatus = (typeof CANCELLATION_STATUSES)[number];

/**
 * The movement types a person can record by hand on the Stock page. This
 * list is what the manual API validates against, so it deliberately does
 * NOT include the sale-driven types below — a manager must not be able to
 * hand-write a "SALE" row that claims an order caused it.
 */
/**
 * Who carries a payment discrepancy. UNASSIGNED is not a placeholder for
 * "we haven't looked yet" — it is the honest answer when the transaction
 * history does not identify a responsible person, and it is what puts the
 * discrepancy in front of a manager instead of blaming someone by default.
 */
export const DISCREPANCY_ACCOUNTABILITY = ["WAITER", "CASHIER", "UNASSIGNED"] as const;
export type DiscrepancyAccountability = (typeof DISCREPANCY_ACCOUNTABILITY)[number];

export const DISCREPANCY_STATUSES = ["OPEN", "RESOLVED"] as const;
export type DiscrepancyStatus = (typeof DISCREPANCY_STATUSES)[number];

/**
 * Where a shortage has got to, in order. Layered on top of the coarse
 * DISCREPANCY_STATUSES above rather than replacing it: a shortage stays
 * OPEN for its whole journey from AWAITING_REVIEW to POSTED, and only
 * becomes RESOLVED once it is fully recovered or written off. The
 * shift-close gate and /my-accountability keep reading `status`, so none
 * of their behaviour changes.
 *
 * - AWAITING_REVIEW        nobody has looked at it yet
 * - AWAITING_RESPONSIBILITY a manager accepted it is real; nobody named yet
 * - AWAITING_SIGNATURE     people are named, not everyone has signed
 * - AWAITING_APPROVAL      everyone named has signed; manager must approve
 * - POSTED                 approved; who owes what is now frozen
 * - OUTSTANDING            posted and still owed (recovery not started)
 * - PARTIALLY_RECOVERED    some money back, a balance remains
 * - RECOVERED              nothing left owing
 * - WRITTEN_OFF            management wrote off the remainder
 */
export const SHORTAGE_STAGES = [
  "AWAITING_REVIEW",
  "AWAITING_RESPONSIBILITY",
  "AWAITING_SIGNATURE",
  "AWAITING_APPROVAL",
  "POSTED",
  "OUTSTANDING",
  "PARTIALLY_RECOVERED",
  "RECOVERED",
  "WRITTEN_OFF",
] as const;
export type ShortageStage = (typeof SHORTAGE_STAGES)[number];

/**
 * Where money recovered against a shortage came from. The two are never
 * converted into one another: a customer settling their bill is revenue
 * and creates a real Payment; a member of staff repaying a loss is neither
 * and creates only a ledger row.
 */
export const SHORTAGE_RECOVERY_SOURCES = ["CUSTOMER", "RESPONSIBLE_PERSON"] as const;
export type ShortageRecoverySource = (typeof SHORTAGE_RECOVERY_SOURCES)[number];

/** Stages at which the shortage is settled — no further money is expected. */
export const SETTLED_SHORTAGE_STAGES: readonly ShortageStage[] = ["RECOVERED", "WRITTEN_OFF"];

/**
 * A refund on a PAID bill: requested by a cashier (reason required), then
 * APPROVED or REJECTED by a manager (reason required), and only an APPROVED
 * one can be COMPLETED — the moment the money actually goes back.
 */
export const REFUND_STATUSES = ["PENDING", "APPROVED", "REJECTED", "COMPLETED"] as const;
export type RefundStatus = (typeof REFUND_STATUSES)[number];

export const INVENTORY_TX_TYPES = ["STOCK_IN", "STOCK_OUT", "ADJUSTMENT", "WASTAGE"] as const;
export type InventoryTxType = (typeof INVENTORY_TX_TYPES)[number];

/**
 * Written only by the system, never by a person: SALE when an order is
 * submitted and the kitchen is told to make the dish, SALE_REVERSED when
 * that order is later cancelled. Both carry the order id that caused them.
 */
export const INVENTORY_SALE_TX_TYPES = ["SALE", "SALE_REVERSED"] as const;
export type InventorySaleTxType = (typeof INVENTORY_SALE_TX_TYPES)[number];

/** Every type that can exist in the ledger — what a reader/DTO must handle. */
export const INVENTORY_TX_TYPES_ALL = [...INVENTORY_TX_TYPES, ...INVENTORY_SALE_TX_TYPES] as const;
export type AnyInventoryTxType = (typeof INVENTORY_TX_TYPES_ALL)[number];

// Which document type(s) a printer is assigned to handle. "ALL" is the
// one-printer-mode default — the restaurant's single physical printer takes
// both KOT and RECEIPT jobs. A second printer can later be added with a
// specific type (e.g. RECEIPT) so it's the only one asked for that document,
// without touching this list or any print/order code.
/**
 * What a physical printer is FOR — a station, never a person. A user
 * signing in uses whichever printer is configured for the job they are
 * doing; no printer belongs to a named waiter or cashier.
 *
 *   KOT     — kitchen order tickets
 *   BILL    — the waiter's pre-payment bill, and (by fallback) KOTs, since
 *             a waiter station with no separate kitchen printer prints both
 *   RECEIPT — payment receipts, accountability forms and shift reports
 *   ALL     — one printer doing everything; the fallback for every document
 *
 * BILL was added 2026-09-13 so a waiter station and a cashier station can
 * have their own printers. Before it, bills and receipts shared RECEIPT and
 * were impossible to separate. `type` is plain TEXT with no constraint, so
 * adding a value needs no migration, and an existing ALL printer keeps
 * taking everything because ALL is last in every chain (see
 * PRINTER_CHAINS in printing/PrinterService.ts).
 */
export const PRINTER_TYPES = ["KOT", "BILL", "RECEIPT", "ALL"] as const;
export type PrinterType = (typeof PRINTER_TYPES)[number];

/** What each role means, in the manager's words — shown in the role selector. */
export const PRINTER_TYPE_MEANING: Record<PrinterType, string> = {
  KOT: "Kitchen order tickets",
  BILL: "Waiter bills, and KOTs when there is no kitchen printer",
  RECEIPT: "Payment receipts, accountability forms and shift reports",
  ALL: "Everything — the fallback for all documents",
};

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

// Product decision 2026-09-07: exactly the three drawer methods
// (DRAWER_PAYMENT_METHOD_CODES) — the business only ever spends Cash,
// M-Pesa, or Card, and every payment-balance figure on the dashboard
// (Payment Balances, Expected Cash) depends on that being a closed set.
// Existing historical Expense rows with the old "OTHER" value are left
// untouched in the database — this only stops new ones from being created.
export const EXPENSE_PAYMENT_METHODS = DRAWER_PAYMENT_METHOD_CODES;
export type ExpensePaymentMethod = DrawerPaymentMethodCode;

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
  // Owner-only for the same reason, and a step further: permanently
  // deleting a stock item destroys its whole movement history and cannot be
  // undone (§ Delete stock item, 2026-09-19). A manager can still do every
  // reversible thing — record movements, rename, re-categorise, merge a
  // duplicate away, deactivate — which covers day-to-day work; only the
  // irreversible one is held back to the owner.
  DELETE_INVENTORY_ITEM: ["OWNER"],
  // The same line drawn on the menu: a dish nobody ever ordered is a typo
  // any manager can clear away, but one that has been SOLD is part of the
  // restaurant's trading history, so removing it for good is the owner's
  // call (§ deleting a dish that has been ordered, 2026-09-19). Past order
  // lines survive either way — they carry their own name and price.
  DELETE_SOLD_MENU_ITEM: ["OWNER"],
  // Stock items and stock movements (in/out/adjustment/wastage) — product
  // decision: only Owner/Manager manage stock, same audience as the other
  // back-office MANAGE_* permissions. No WAITER/CASHIER access at all.
  MANAGE_INVENTORY: ["OWNER", "MANAGER"],
  // Reversing an already-recorded payment is a correction of a real
  // financial transaction, not routine cashier work — same audience as
  // BILL_REPRINT/APPLY_DISCOUNT/DECIDE_CANCELLATION.
  VOID_PAYMENT: ["OWNER", "MANAGER"],
  // Marking that a recorded payment's money really arrived (an M-Pesa
  // statement line, cash in the drawer). The person who recorded a payment
  // can never also confirm it — paymentService enforces that, not this list.
  CONFIRM_PAYMENT: ["OWNER", "MANAGER", "CASHIER"],
  // A cashier can never refund directly — only ask. Completing an approved
  // refund (handing the money back) is the same audience as asking.
  REQUEST_REFUND: ["OWNER", "MANAGER", "CASHIER"],
  DECIDE_REFUND: ["OWNER", "MANAGER"],
  // Raising, assigning and resolving payment discrepancies — and, since
  // 2026-09-13, reviewing a shortage and naming who carries it.
  REVIEW_DISCREPANCY: ["OWNER", "MANAGER"],
  // Signing for a share of a shortage. Deliberately the widest list here:
  // anyone who can be held responsible must be able to acknowledge it, and
  // that is any active member of staff. discrepancyService enforces the
  // real rule this list cannot express — you may only acknowledge your own
  // share, unless you are a manager recording that the signed paper form
  // came back.
  ACKNOWLEDGE_ACCOUNTABILITY: ["OWNER", "MANAGER", "CASHIER", "WAITER"],
  // Approving and posting a shortage. Same audience as the other
  // money-decision permissions.
  APPROVE_ACCOUNTABILITY: ["OWNER", "MANAGER"],
  // Taking money back against a posted shortage — a cashier act, like
  // settling any other payment (SETTLE_PAYMENT's audience). A customer
  // returning the next day to pay an old bill is handled at the till by
  // whoever is on it.
  RECORD_RECOVERY: ["OWNER", "MANAGER", "CASHIER"],
  // Accepting a loss. Deliberately narrower than recording money coming
  // back: writing off is management deciding the restaurant will not get
  // it, and is never something a till operator does.
  WRITE_OFF_ACCOUNTABILITY: ["OWNER", "MANAGER"],
  // Printing the SHORTAGE / ACCOUNTABILITY FORM. The cashier prints it —
  // that is their step in this workflow — and a manager may print it
  // again for the meeting. Printing decides nothing, so this is the
  // widest of the three accountability permissions bar acknowledging.
  PRINT_ACCOUNTABILITY: ["OWNER", "MANAGER", "CASHIER"],
} as const satisfies Record<string, readonly Role[]>;

export type Permission = keyof typeof ROLE_PERMISSIONS;

/** Client-side convenience for `ROLE_PERMISSIONS[permission].includes(role)` — the actual enforcement is always server-side (requireRole()). */
export function hasPermission(role: Role | undefined, permission: Permission): boolean {
  if (!role) return false;
  return (ROLE_PERMISSIONS[permission] as readonly Role[]).includes(role);
}
