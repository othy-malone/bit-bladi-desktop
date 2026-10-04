import type {
  AnalyticsPeriod,
  AnyInventoryTxType,
  DiscrepancyAccountability,
  DiscrepancyStatus,
  BillStatus,
  CancellationStatus,
  DiscountType,
  ExpensePaymentMethod,
  DrawerPaymentMethodCode,
  KitchenStatus,
  OrderStatus,
  OrderType,
  PaymentMethodCode,
  PrinterConnectionType,
  PrinterType,
  RefundStatus,
  Role,
  ShiftRailKey,
  StaffTitle,
  ShiftStatus,
  ShortageRecoverySource,
  ShortageStage,
  TableStatus,
} from "./enums.js";

/** User shape safe to send to clients — never includes pinHash. */
export interface PublicUser {
  id: string;
  name: string;
  email: string;
  role: Role;
  isActive: boolean;
  /**
   * This person must choose a new PIN before doing anything else — their PIN
   * is too easy to guess, or someone else set it or has seen it. The server
   * refuses every other action until they do (middleware/auth.ts).
   */
  mustChangePin: boolean;
  /** "WAITRESS" for a waitress (role stays WAITER); null otherwise. Show staffRoleLabel(role, title). */
  title: StaffTitle | null;
}

/** Staff sign in with a PIN, not an email/password — see authService.loginWithPin. */
export interface LoginRequestBody {
  pin: string;
}

export interface LoginResponseBody {
  user: PublicUser;
  accessToken: string;
}

/** A brand-new install has no accounts yet — the first screen then creates the Owner. */
export interface SetupStatusDto {
  needsSetup: boolean;
}

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
  };
}

// ── Menu ─────────────────────────────────────────────────────────────

export interface MenuItemDto {
  id: string;
  name: string;
  description: string | null;
  price: string; // Decimal serialized as string — format with formatMoney()
  imageUrl: string | null;
  /** The manager's own on/off switch (Disable/Enable in Menu Management). */
  isAvailable: boolean;
  /**
   * Automatic, from stock: true when this dish is stock-tracked (it has a
   * recipe on an active stock item) and there isn't enough on hand for even
   * one more sale. The dish stays on the menu; it just can't be sold until
   * stock is recorded again. Always false for dishes that don't track stock.
   */
  isOutOfStock: boolean;
}

/**
 * How many of each stock-tracked dish can be sold right now. Dishes that
 * don't track stock are simply absent (they are never out of stock).
 * Authenticated — the exact count isn't published on the public menu.
 */
export interface MenuAvailabilityRow {
  menuItemId: string;
  availableQuantity: number;
  isOutOfStock: boolean;
}

export interface CategoryDto {
  id: string;
  name: string;
  sortOrder: number;
  items: MenuItemDto[];
}

/** One line of a dish's recipe, as shown to a manager. */
export interface MenuItemIngredientDto {
  inventoryItemId: string;
  inventoryItemName: string;
  unit: string;
  /** How much of that stock item one sale of the dish consumes. */
  quantityPerSale: string;
  /**
   * False when the stock item behind this line has been deactivated. The
   * line still exists and still looks like a link, but a sale deducts
   * nothing from it — applySaleDeduction skips inactive items so a stale
   * link can never fail a sale — so unless the manager is told, the dish
   * silently stops being tracked. See StockLinkStatus below.
   */
  isTracking: boolean;
}

/**
 * Whether selling a dish actually moves stock:
 * - TRACKED    — at least one recipe line on an active stock item.
 * - NOT_LINKED — no recipe at all; sells freely, writes no inventory rows.
 * - BROKEN     — has recipe lines, but every one points at a deactivated
 *                stock item, so the dish looks linked and tracks nothing.
 *                Always a mistake, and invisible before this field existed.
 */
export type StockLinkStatus = "TRACKED" | "NOT_LINKED" | "BROKEN";

/**
 * The manager-only view of a dish. Carries the recipe, which is
 * deliberately absent from MenuItemDto above: GET /menu is public (no auth
 * middleware — see menu.routes.ts), so putting these fields on the shared
 * DTO would publish the restaurant's stock structure to anyone.
 */
export interface ManagedMenuItemDto extends MenuItemDto {
  ingredients: MenuItemIngredientDto[];
  /** How many can be sold from current stock; null when the dish doesn't track stock. */
  availableQuantity: number | null;
  /** Derived from `ingredients` — the single field that says whether selling this dish moves stock. */
  stockLinkStatus: StockLinkStatus;
}

export interface ManagedCategoryDto {
  id: string;
  name: string;
  sortOrder: number;
  items: ManagedMenuItemDto[];
}

// ── Tables & Orders ──────────────────────────────────────────────────

/** This build's version — shown by /health and in the release notes (docs/RELEASE.md). */
export const APP_VERSION = "0.8.0";

/**
 * The most of one dish a single order line can ask for (production hardening
 * M1) — enforced by the order API's validation, and by the cart before Send.
 */
export const MAX_ORDER_ITEM_QUANTITY = 99;

export interface OrderItemDto {
  id: string;
  /**
   * Null once the dish itself has been deleted (§ deleting a dish that has
   * been ordered). The line is still complete — `name` and `price` below are
   * its own snapshot, taken when it was ordered, and are what every screen
   * and printed document shows.
   */
  menuItemId: string | null;
  name: string;
  price: string;
  quantity: number;
  notes: string | null;
}

export interface OrderDto {
  id: string;
  orderNumber: number;
  status: OrderStatus;
  subtotal: string;
  discountTotal: string;
  taxTotal: string;
  total: string;
  notes: string | null;
  createdAt: string;
  waiterName: string;
  items: OrderItemDto[];
  /** null once no KOT was ever created for this order (never happens on the current flow, but keeps this optional-safe). */
  kitchenOrderId: string | null;
  kotPrintedAt: string | null;
  kotPrintFailedAt: string | null;
  /** Why the last print attempt failed (e.g. "connection refused", "No printer is configured for KOT"); null once printed, or if it never failed. */
  kotPrintFailReason: string | null;
}

/**
 * The live state of one session — a dine-in table's, or one online order's.
 * Split out of TableDto so an online order, which has no physical table of
 * its own, can carry exactly the same shape and drive the same order screen.
 */
export interface ActiveSessionDto {
  id: string;
  openedAt: string;
  orders: OrderDto[];
  billPrintedAt: string | null;
  billPrintedByName: string | null;
  billReprintCount: number;
  billPrintFailedAt: string | null;
  /** Why the most recent bill print attempt failed; null once it succeeds, or if it never failed. */
  billPrintFailReason: string | null;
  /** Optional online-order customer details — always null for dine-in. */
  customerName: string | null;
  customerPhone: string | null;
  deliveryAddress: string | null;
  riderInfo: string | null;
  deliveryNotes: string | null;
}

export interface TableDto {
  id: string;
  number: string;
  capacity: number;
  status: TableStatus;
  isActive: boolean;
  notes: string | null;
  /**
   * DINE_IN for every real table. ONLINE marks the one controlled
   * pseudo-table that carries online orders — hidden from the floor grid,
   * and never OCCUPIED.
   */
  kind: OrderType;
  activeSession: ActiveSessionDto | null;
}

/**
 * One online order: its own session, its own bill, settled independently of
 * every other online order. `tableId` is the shared ONLINE pseudo-table it
 * hangs off, kept so it can reuse the table-shaped order screen and the
 * printing path unchanged.
 */
export interface OnlineOrderDto {
  sessionId: string;
  tableId: string;
  /** What prints as "Table:" — always "ONLINE". */
  tableNumber: string;
  session: ActiveSessionDto;
}

/** A row in the open-orders list behind the ONLINE tile. */
export interface OnlineOrderSummaryDto {
  sessionId: string;
  orderNumbers: number[];
  total: string;
  /**
   * How this order has been paid so far, as the labels the cashier tapped
   * ("Cash", "M-Pesa Paybill", "Paid Online", ...) — empty until the first
   * payment. Lets the floor see where an online order's money actually came
   * from without opening the bill.
   */
  paymentMethods: string[];
  customerName: string | null;
  customerPhone: string | null;
  deliveryAddress: string | null;
  billPrintedAt: string | null;
  billNumber: number | null;
  waiterName: string | null;
  openedAt: string;
}

export interface PrintBillResponseBody {
  success: boolean;
  reason: string | null;
  table: TableDto;
}

export interface CreateOrderResponseBody {
  order: OrderDto;
  table: TableDto;
  /**
   * The session the order landed on. Dine-in clients already knew it from
   * `table.activeSession`; a brand-new online order does not — this is what
   * the client navigates to once the first round is sent.
   */
  tableSessionId: string;
  kind: OrderType;
}

export interface FindOrderByNumberResponseBody {
  order: OrderDto;
  tableId: string;
  tableNumber: string;
  /**
   * The exact session the order belongs to. The ONLINE pseudo-table holds
   * many open sessions at once, so the table id alone can no longer identify
   * which bill the cashier asked for.
   */
  tableSessionId: string;
  kind: OrderType;
}

// ── Kitchen ──────────────────────────────────────────────────────────

export interface KitchenOrderItemDto {
  name: string;
  quantity: number;
  notes: string | null;
}

export interface KitchenOrderDto {
  id: string;
  orderId: string;
  orderNumber: number;
  status: KitchenStatus;
  tableNumber: string;
  waiterName: string;
  createdAt: string;
  printedAt: string | null;
  printFailedAt: string | null;
  printFailReason: string | null;
  items: KitchenOrderItemDto[];
}

// ── Billing & Payments ───────────────────────────────────────────────

export interface ReceiptDto {
  id: string;
  paymentId: string;
  receiptNumber: number;
  printedAt: string | null;
  printFailedAt: string | null;
  reprintCount: number;
}

export interface PaymentDto {
  id: string;
  billId: string;
  methodCode: PaymentMethodCode;
  channel: string | null;
  reference: string | null;
  /**
   * What the business actually RECEIVED: amount handed over − change given
   * back. This is the figure every total uses. A KES 800 bill paid with a
   * KES 1,000 note is amount "800", amountTendered "1000", change "200".
   */
  amount: string;
  /** What the customer handed over. */
  amountTendered: string;
  /** What was handed back (cash only — always 0 for M-Pesa/card). */
  change: string;
  /** Who RECORDED the payment. */
  cashierId: string;
  cashierName: string;
  /** Who CONFIRMED the money actually arrived — null until someone does. */
  confirmedByName: string | null;
  confirmedAt: string | null;
  createdAt: string;
  receipt: ReceiptDto | null;
  voidedAt: string | null;
  voidedByName: string | null;
  voidReason: string | null;
}

/**
 * A non-voided payment nobody has confirmed yet. For M-Pesa and card that
 * means the money has NOT been checked against the M-Pesa statement / card
 * terminal — the reference was only typed in by the person who recorded it.
 */
export interface UnconfirmedPaymentDto {
  paymentId: string;
  billId: string;
  billNumber: number;
  tableNumber: string;
  methodCode: PaymentMethodCode;
  channel: string | null;
  reference: string | null;
  /** Received (tendered − change). */
  amount: string;
  cashierId: string;
  cashierName: string;
  createdAt: string;
}

export interface VoidPaymentResponseBody {
  payment: PaymentDto;
  bill: BillDto;
  table: TableDto;
}

export interface BillDto {
  id: string;
  billNumber: number;
  tableSessionId: string;
  tableNumber: string;
  /**
   * How this order reached the restaurant. The cashier screen uses it for
   * one thing only: offering "Paid Online" on an online order and nowhere
   * else, so that settlement can never be picked by accident on a bill whose
   * money really is due at the counter.
   */
  kind: OrderType;
  /** The original waiter — the one who sent the table's first order. Never changes. */
  waiterId: string | null;
  waiterName: string | null;
  status: BillStatus;
  total: string;
  amountPaid: string;
  balance: string;
  // The waiter's pre-payment bill printout — payment cannot be settled
  // until this is set (see paymentService.recordPayment).
  billPrintedAt: string | null;
  orders: OrderDto[];
  payments: PaymentDto[];
  /** Refund requests against this bill's payments, in every status. */
  refunds: RefundRequestDto[];
}

// ── Refunds (request → manager decision → completion) ───────────────

export interface RefundRequestDto {
  id: string;
  paymentId: string;
  billId: string;
  billNumber: number;
  tableNumber: string;
  waiterName: string | null;
  /** Who recorded the original payment being refunded. */
  paymentCashierName: string;
  methodCode: PaymentMethodCode;
  channel: string | null;
  /** What the refunded payment actually brought in (tendered − change) — the most that can ever be refunded on it. */
  paymentAmount: string;
  amount: string;
  reason: string;
  status: RefundStatus;
  requestedByName: string;
  createdAt: string;
  decidedByName: string | null;
  decidedAt: string | null;
  decisionReason: string | null;
  completedByName: string | null;
  completedAt: string | null;
}

/**
 * A bill the waiter has printed that hasn't been fully paid. Printing a bill
 * never means it was paid. `billNumber` is null until a cashier opens the
 * bill — the waiter's print happens before any Bill row exists.
 */
export interface PendingPrintedBillRow {
  tableId: string;
  tableNumber: string;
  /** Which bill route opens this row — a table's, or one online order's session. */
  kind: OrderType;
  tableSessionId: string;
  billId: string | null;
  billNumber: number | null;
  orderNumbers: number[];
  waiterName: string | null;
  amount: string;
  amountPaid: string;
  balance: string;
  printedAt: string;
  printedByName: string | null;
  paymentStatus: "UNPAID" | "PARTIALLY_PAID";
}

/** One payment line on the bill ledger. */
export interface BillLedgerPaymentRow {
  paymentId: string;
  methodCode: PaymentMethodCode;
  channel: string | null;
  reference: string | null;
  /** Received (tendered − change). */
  amount: string;
  amountTendered: string;
  change: string;
  recordedByName: string;
  confirmedByName: string | null;
  confirmedAt: string | null;
  createdAt: string;
  voided: boolean;
}

/**
 * Permanent ownership of one bill: who served it, what was owed, what came
 * in, who recorded and confirmed each payment. Everything here is read from
 * the existing Bill/Order/Payment rows — nothing is copied or recomputed
 * into a second store.
 */
export interface BillLedgerRow {
  billId: string;
  billNumber: number;
  tableNumber: string;
  orderNumbers: number[];
  waiterName: string | null;
  /** The cashier who opened the bill at the till. */
  openedByName: string;
  status: BillStatus;
  amountDue: string;
  amountReceived: string;
  /** received − due. Negative means still short. */
  difference: string;
  refundedTotal: string;
  printedAt: string | null;
  printedByName: string | null;
  payments: BillLedgerPaymentRow[];
  openDiscrepancies: number;
  createdAt: string;
}

export interface CreateBillResponseBody {
  bill: BillDto;
}

export interface RecordPaymentResponseBody {
  payment: PaymentDto;
  receipt: ReceiptDto;
  bill: BillDto;
  table: TableDto;
  change: string;
}

// ── Users ────────────────────────────────────────────────────────────

export interface CreateUserRequestBody {
  name: string;
  email: string;
  pin: string;
  role: Role;
}

export interface UpdateUserRequestBody {
  name?: string;
  role?: Role;
  isActive?: boolean;
  pin?: string;
}

// ── Menu management ──────────────────────────────────────────────────

export interface CreateCategoryRequestBody {
  name: string;
  sortOrder?: number;
}

export interface CreateMenuItemRequestBody {
  categoryId: string;
  name: string;
  description?: string;
  price: number;
  imageUrl?: string;
}

export interface UpdateMenuItemRequestBody {
  categoryId?: string;
  name?: string;
  description?: string;
  price?: number;
  isAvailable?: boolean;
}

// ── Cancellations ────────────────────────────────────────────────────

export interface CancellationRequestDto {
  id: string;
  orderId: string;
  orderNumber: number;
  tableNumber: string;
  orderTotal: string;
  requestedByName: string;
  reason: string;
  status: CancellationStatus;
  decidedByName: string | null;
  decidedAt: string | null;
  createdAt: string;
}

export interface RequestCancellationRequestBody {
  reason: string;
}

// ── Discounts ────────────────────────────────────────────────────────

export interface ApplyDiscountRequestBody {
  type: DiscountType;
  value: number;
  reason: string;
}

export interface DiscountDto {
  id: string;
  orderId: string;
  type: DiscountType;
  value: string;
  reason: string;
  appliedByName: string;
  createdAt: string;
}

// ── Business Day ─────────────────────────────────────────────────────

export interface BusinessDayDto {
  id: string;
  openedAt: string;
  closedAt: string | null;
  isClosed: boolean;
  openedByName: string;
  closedByName: string | null;
  cashTotal: string | null;
  mpesaTotal: string | null;
  cardTotal: string | null;
  /**
   * Online orders the customer had already paid for on the platform. Part
   * of grandTotal (it is real revenue) but never part of expectedCash —
   * none of it arrives at the counter. Null on every day closed before
   * Online ordering existed, which reads correctly as "no online sales".
   */
  onlineTotal: string | null;
  grandTotal: string | null;
  openingCash: string;
  expectedCash: string | null;
  actualCashCounted: string | null;
  cashDifference: string | null;
}

/** What every screen shows about the business day (any signed-in role). */
export interface BusinessDayStatusDto {
  isOpen: boolean;
  openedAt: string | null;
  openedByName: string | null;
  hoursOpen: number | null;
  /** Settings → businessDayWarnHours. */
  warnAfterHours: number;
  /** Open longer than warnAfterHours — a manager should close the day. */
  isOverdue: boolean;
}

// ── Reports ──────────────────────────────────────────────────────────

export interface DailySummaryDto {
  businessDay: BusinessDayDto | null;
  totalSales: string;
  totalTransactions: number;
  cancelledOrders: number;
  pendingCancellations: number;
  tablesOccupied: number;
  discountsTotal: string;
  paymentBreakdown: { methodCode: PaymentMethodCode; total: string }[];
  topSellingItems: { name: string; quantity: number; revenue: string }[];
}

export interface ProductReportRow {
  name: string;
  quantitySold: number;
  revenue: string;
}

export interface StaffReportRow {
  userId: string;
  name: string;
  role: Role;
  /** "WAITRESS" for a waitress; null otherwise. */
  title: StaffTitle | null;
  count: number;
  totalAmount: string;
}

export interface PaymentReportRow {
  methodCode: PaymentMethodCode;
  total: string;
  count: number;
}

/**
 * One payment method's share of what online orders actually brought in
 * (§ Online payment tracking, 2026-09-18) — payments recorded on bills whose
 * session sits on the ONLINE pseudo-table, grouped by the method the cashier
 * chose.
 *
 * Payment-based, not order-based, so it answers "where did the money for
 * online orders arrive" rather than "what was ordered online". It is a
 * filtered view of payments that are already counted once in Sales,
 * Transactions, Revenue and the Payment Breakdown — it adds no new money to
 * any total, and must never be added to them.
 */
export interface OnlinePaymentMethodRow {
  methodCode: PaymentMethodCode;
  label: string;
  count: number;
  total: string;
  /** True for ONLINE: settled on the platform, so none of it reached a till. */
  isOffCounter: boolean;
}

/** Sales split by how the order reached the restaurant (§ Sales by Order Type). */
export interface SalesByOrderTypeRow {
  kind: OrderType;
  label: string;
  orderCount: number;
  total: string;
}

export interface CancellationReportRow {
  orderNumber: number;
  tableNumber: string;
  requestedByName: string;
  decidedByName: string | null;
  status: CancellationStatus;
  reason: string;
  orderTotal: string;
  createdAt: string;
}

// ── Expenses & Cash Withdrawals ──────────────────────────────────────

export interface ExpenseCategoryDto {
  id: string;
  name: string;
  isDefault: boolean;
}

export interface ExpenseDto {
  id: string;
  amount: string;
  categoryId: string;
  categoryName: string;
  description: string;
  paymentMethod: ExpensePaymentMethod;
  note: string | null;
  recordedByName: string;
  createdAt: string;
  voidedAt: string | null;
  voidedByName: string | null;
  voidReason: string | null;
}

export interface CashWithdrawalDto {
  id: string;
  amount: string;
  /** Which of the 3 payment balances this was taken from — see PaymentBalancesDto. */
  paymentMethod: DrawerPaymentMethodCode;
  reason: string;
  note: string | null;
  recordedByName: string;
  createdAt: string;
  voidedAt: string | null;
  voidedByName: string | null;
  voidReason: string | null;
}

// ── Inventory (Owner/Manager stock tracking) ────────────────────────

export interface InventoryCategoryDto {
  id: string;
  name: string;
  sortOrder: number;
  isDefault: boolean;
}

export interface InventoryItemDto {
  id: string;
  name: string;
  unit: string;
  categoryId: string | null;
  categoryName: string | null;
  quantityOnHand: string;
  lowStockThreshold: string;
  isLowStock: boolean;
  /** Nothing left on hand (≤ 0) — every dish drawing on it is OUT OF STOCK until restocked. */
  isOutOfStock: boolean;
  isActive: boolean;
  /**
   * How many dishes' recipes draw on this item. Deactivating it while this
   * is above zero would silently stop tracking every one of them, so the
   * Stock page shows the count and the API refuses that deactivation.
   */
  usedInRecipeCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface InventoryTransactionDto {
  id: string;
  inventoryItemId: string;
  inventoryItemName: string;
  type: AnyInventoryTxType;
  quantity: string;
  note: string | null;
  recordedByName: string;
  /** Set only on SALE / SALE_REVERSED rows — which order caused the movement. */
  orderNumber: number | null;
  createdAt: string;
}

// ── Financial analytics (Manager Dashboard) ─────────────────────────

export interface SalesSeriesPointDto {
  label: string;
  gross: string;
  net: string;
}

export interface ExpenseSeriesPointDto {
  label: string;
  amount: string;
}

export interface PaymentBreakdownRowDto {
  methodCode: PaymentMethodCode;
  amount: string;
  percentage: number;
}

export interface SalesAnalyticsDto {
  period: AnalyticsPeriod;
  rangeLabel: string;
  /** "YYYY-MM-DD": the first restaurant-local calendar date of the range (the selected date, for DAILY). */
  startDate: string;
  /** "YYYY-MM-DD": today's restaurant-local date, as the server sees it — the date picker's default and upper bound. */
  today: string;
  grossSales: string;
  discounts: string;
  netSales: string;
  transactions: number;
  averageTransaction: string;
  cancelledOrders: number;
  expenses: string;
  cashWithdrawals: string;
  /** netSales − expenses − cashWithdrawals — "what's actually left of the business's earnings" for this period, after money spent and money taken out. */
  remainingEarnings: string;
  series: SalesSeriesPointDto[];
  paymentBreakdown: PaymentBreakdownRowDto[];
  topSellingItems: { name: string; quantity: number; revenue: string }[];
}

export interface ExpenseCategoryBreakdownRowDto {
  categoryName: string;
  amount: string;
  percentage: number;
}

export interface ExpenseAnalyticsDto {
  period: AnalyticsPeriod;
  rangeLabel: string;
  totalExpenses: string;
  series: ExpenseSeriesPointDto[];
  byCategory: ExpenseCategoryBreakdownRowDto[];
}

/**
 * Live preview of the current business day's cash position — used both by
 * the dashboard (read-only) and the Close Business Day flow (where the
 * manager then enters actualCashCounted). otherCashIncome is always "0.00"
 * today: there is no feature yet for recording non-sales cash income, but
 * the line is kept in the formula/UI for transparency (see
 * financeAnalyticsService.cashBalance).
 */
export interface CashBalanceDto {
  openingCash: string;
  cashSales: string;
  otherCashIncome: string;
  cashExpenses: string;
  cashWithdrawals: string;
  expectedCash: string;
  actualCashCounted: string | null;
  cashDifference: string | null;
}

/**
 * The business's current, all-time, actual balance in each payment channel
 * — NOT scoped to the dashboard's Today/Week/Month/Year period selector
 * (§ Payment Balances, product decision 2026-09-07). Each figure is
 * cumulative-since-ever: total received via that method, minus every
 * expense and withdrawal ever taken from that same method. Deliberately
 * excludes BusinessDay.openingCash — that's a per-day physical-till float
 * for Expected Cash reconciliation (see CashBalanceDto), not new money, and
 * summing it across every day ever opened would double-count carried-over
 * cash.
 */
export interface PaymentBalancesDto {
  cash: string;
  mpesa: string;
  card: string;
  /**
   * Orders the delivery platform already collected for, all time. Its own
   * figure and never folded into cash/mpesa/card: that money never reached a
   * till, so it can't be counted at close or spent from, and no expense or
   * withdrawal is drawn against it.
   *
   * An online order settled AT THE COUNTER is not here — it is an ordinary
   * Cash/M-Pesa/Card payment carrying an "Online ..." channel and sits in
   * that balance, which is the whole point of recording how it was really
   * paid. There is no separate financial "Online" account.
   */
  onlinePaid: string;
  /**
   * cash + mpesa + card + onlinePaid, shown as "Total Revenue" on the
   * dashboard (§ 2026-09-19; it previously stopped at the three drawer
   * rails, leaving Paid Online off the headline figure).
   *
   * The name is older than the figure and is looser than it sounds: the
   * three drawer balances are already net of every expense and withdrawal,
   * so this is what the business holds plus what the platform holds — not
   * gross takings. Renaming the card is a product call, not a code one.
   *
   * Each of the four is summed from the payment records rather than from the
   * rendered cards, so nothing is counted twice: a payment has one
   * methodCode and lands in exactly one of them.
   */
  total: string;
}

// ── Audit Log ────────────────────────────────────────────────────────

export interface AuditLogDto {
  id: string;
  userName: string | null;
  action: string;
  entityType: string;
  entityId: string;
  oldValue: string | null;
  newValue: string | null;
  createdAt: string;
}

export interface PaginatedResponse<T> {
  items: T[];
  nextCursor: string | null;
}

// ── Printers ─────────────────────────────────────────────────────────

export interface PrinterDto {
  id: string;
  name: string;
  type: PrinterType;
  connectionType: PrinterConnectionType;
  ip: string | null;
  port: number;
  windowsPrinterName: string | null;
  isEnabled: boolean;
}

// ── Public restaurant settings (§8, §24) ────────────────────────────

/** What the receipt/bill "Price" column shows: the line total (qty × price) or the unit price. */
export type ReceiptPriceMode = "LINE_TOTAL" | "UNIT_PRICE";

export interface RestaurantSettingsDto {
  name: string;
  phone: string;
  address: string;
  hours: Record<string, string>;
  socials: Record<string, string>;
  /** Print the logo on the KOT too (receipts and bills always have it). */
  kotShowLogo: boolean;
  receiptPriceMode: ReceiptPriceMode;
  /** Shared terminal: sign out after this many minutes without activity. */
  idleLogoutMinutes: number;
  /** Warn every screen when the open business day is older than this. */
  businessDayWarnHours: number;
}

// ── Printed documents (receipt / bill / KOT) ─────────────────────────

export type PrintDocumentKind = "RECEIPT" | "BILL" | "KOT" | "ACCOUNTABILITY";

/**
 * One row of a thermal document. The same rows drive the real printer
 * (ESC/POS, 48 columns), the receipt PDF and the on-screen preview — so the
 * preview is exactly what prints.
 */
export type PrintDocumentRow =
  | { kind: "logo" }
  | { kind: "center"; text: string; bold?: boolean; large?: boolean }
  | { kind: "pair"; label: string; value: string; bold?: boolean; large?: boolean }
  /** Item / Qty / (Price or Notes) — a table row, or its header. */
  | { kind: "columns"; item: string; qty: string; last: string; header?: boolean; bold?: boolean }
  /** An indented line under the item above it (a KOT item's note). */
  | { kind: "note"; text: string }
  /**
   * A ruled line for a real pen, with its caption underneath. The
   * accountability form is signed on paper — this POS has no electronic
   * signature and deliberately does not pretend to — so the printed form
   * has to leave room for one.
   */
  | { kind: "signature"; label: string }
  | { kind: "divider" }
  | { kind: "blank" };

export interface PrintDocumentDto {
  kind: PrintDocumentKind;
  /** "R5057", "B58", "K1092" — null for a bill not printed yet (its number is reserved at first print). */
  number: string | null;
  rows: PrintDocumentRow[];
}

// ── Database backups ─────────────────────────────────────────────────

export interface BackupInfoDto {
  fileName: string;
  /** ISO timestamp */
  createdAt: string;
  sizeBytes: number;
}

export type BackupTrigger = "SCHEDULED" | "MANUAL" | "DAY_CLOSE";

/** One backup attempt, successful or not (backupService.ts). */
export interface BackupRunDto {
  id: string;
  trigger: BackupTrigger;
  status: "SUCCESS" | "FAILED";
  startedAt: string;
  finishedAt: string | null;
  fileName: string | null;
  sizeBytes: number | null;
  /** SQLite's own integrity check passed on the finished file. */
  verified: boolean;
  error: string | null;
  copyStatus: "NOT_CONFIGURED" | "COPIED" | "FAILED";
  copyPath: string | null;
  copyError: string | null;
}

export interface BackupStatusDto {
  lastSuccess: BackupRunDto | null;
  lastFailure: BackupRunDto | null;
  recentRuns: BackupRunDto[];
  /** No successful backup for longer than a day and a bit — something is wrong. */
  isOverdue: boolean;
  /** Automatic backups run once this many hours have passed since the last good one. */
  scheduleHours: number;
  /** How many backups are kept in each place before the oldest is removed. */
  retentionCount: number;
  /** On this PC, next to the live database. */
  localDir: string;
  /** Settings → where each backup is also copied; "" when not configured. */
  copyDir: string;
}

// ── Cashier Shifts ───────────────────────────────────────────────────

export interface ShiftDto {
  id: string;
  shiftNumber: number;
  cashierId: string;
  cashierName: string;
  status: ShiftStatus;
  openedAt: string;
  openingCash: string;
  closedAt: string | null;
  cashCounted: string | null;
  cashDifference: string | null;
  closedByName: string | null;
  isOverride: boolean;
  overrideReason: string | null;
  overrideByName: string | null;
  overrideAt: string | null;
  reportPrintedAt: string | null;
  reportPrintFailedAt: string | null;
}

export interface PendingBillRow {
  billId: string;
  billNumber: number;
  orderNumbers: number[];
  tableNumber: string;
  waiterName: string | null;
  total: string;
  amountPaid: string;
  /** total − amountPaid. */
  balance: string;
  /** Everyone who recorded a (non-voided) payment on this bill. */
  recordedByNames: string[];
  billPrintedAt: string | null;
  paymentStatus: "NOT_CONFIRMED" | "PARTIALLY_PAID";
  createdAt: string;
}

/**
 * One payment behind a reconciliation rail's expected total. "Expected" is
 * what the POS recorded; the rail's actual is entered once for the whole
 * rail (the statement total), so a line is individually settled only when
 * someone other than its recorder has confirmed it.
 */
export interface ReconciliationTransactionRow {
  paymentId: string;
  billId: string;
  billNumber: number;
  tableNumber: string;
  waiterName: string | null;
  /** Who recorded it. */
  cashierId: string;
  cashierName: string;
  confirmedByName: string | null;
  confirmedAt: string | null;
  methodCode: PaymentMethodCode;
  channel: string | null;
  reference: string | null;
  /** The POS amount for this payment. */
  expected: string;
  /** Completed refunds paid back out of this payment. */
  refunded: string;
  createdAt: string;
}

/** Expected vs actual for one payment rail at shift close. */
export interface MethodReconciliationRow {
  /**
   * Which rail this row reconciles. Typed rather than a bare string so the
   * screens can look the row's counted field up in SHIFT_COUNT_FIELD_BY_RAIL
   * without a cast — the lookup that silently returned undefined for
   * MPESA_ONLINE while this was `string`.
   */
  key: ShiftRailKey;
  label: string;
  expected: string;
  /** Null until someone counts/enters it. */
  actual: string | null;
  /** actual - expected; null while uncounted. Negative is a shortage. */
  difference: string | null;
  isBalanced: boolean;
  /** Completed refunds paid out of this rail during the shift (already netted out of `expected`). */
  refunds: string;
  /** Every payment making up `expected` — shown line by line when the rail doesn't balance. */
  transactions: ReconciliationTransactionRow[];
}

export interface ShiftBalanceDto {
  expectedCash: string;
  cashCounted: string | null;
  cashDifference: string | null;
  isCashBalanced: boolean;
  /** Every rail — cash, the three M-Pesa channels, card — side by side. */
  reconciliation: MethodReconciliationRow[];
  /** Every OPEN bill this cashier opened — outstandingBills + missingBills. */
  pendingBills: PendingBillRow[];
  /** Part-paid: some money was recorded, but less than the bill. */
  outstandingBills: PendingBillRow[];
  /** Nothing recorded at all against a bill the customer was given. */
  missingBills: PendingBillRow[];
  invalidPaymentsCount: number;
  /** Completed refunds this cashier paid out during the shift. */
  refundsTotal: string;
  /** Unresolved discrepancies attached to this shift — blocks a clean close. */
  openDiscrepancies: PaymentDiscrepancyDto[];
  /** The subset of openDiscrepancies nobody can be held to yet (UNASSIGNED). */
  managerReviewRequired: PaymentDiscrepancyDto[];
  canCloseOrPrint: boolean;
  blockReasons: string[];
}

/**
 * One person's share of one shortage, as the manager screens show it.
 * `userRole` is read live from the User row rather than stored, so it stays
 * correct if someone changes role — the responsibility stays with the
 * person either way.
 */
export interface ShortageAssignmentDto {
  id: string;
  userId: string;
  userName: string;
  userRole: Role;
  userIsActive: boolean;
  amount: string;
  assignedByName: string;
  assignedAt: string;
  reason: string;
  /**
   * What this person still owes: their share, less their own payments,
   * less their proportional part of any customer money or write-off. A
   * customer settling the bill clears everyone; one person paying never
   * reduces another's share.
   */
  remaining: string;
  /** Set once the signed paper form is back. Null means still awaiting signature. */
  acknowledgedAt: string | null;
  /** Who recorded the signature — the person themselves, or a manager on their behalf. */
  acknowledgedByName: string | null;
}

/** One payment back against a shortage — see ShortageRecovery in schema.prisma. */
export interface ShortageRecoveryDto {
  id: string;
  amount: string;
  source: ShortageRecoverySource;
  methodCode: string;
  reference: string | null;
  note: string | null;
  /** The responsible person who paid; null for a customer settlement. */
  paidByName: string | null;
  paidByRole: Role | null;
  /** The real Payment this created, for a customer settlement. */
  paymentId: string | null;
  receivedByName: string;
  createdAt: string;
}

export interface ShortageWriteOffDto {
  id: string;
  amount: string;
  reason: string;
  authorizedByName: string;
  createdAt: string;
}

export interface PaymentDiscrepancyDto {
  id: string;
  billId: string | null;
  billNumber: number | null;
  tableNumber: string | null;
  waiterId: string | null;
  waiterName: string | null;
  cashierId: string | null;
  cashierName: string | null;
  shiftId: string | null;
  methodCode: string;
  channel: string | null;
  expectedAmount: string;
  actualAmount: string;
  /** actual - expected. Negative is a shortage. */
  difference: string;
  accountability: DiscrepancyAccountability;
  reason: string;
  status: DiscrepancyStatus;
  createdByName: string;
  createdAt: string;
  resolvedByName: string | null;
  resolvedAt: string | null;
  resolutionReason: string | null;
  resolvedAccountability: DiscrepancyAccountability | null;
  /** Who (re)assigned it while it was open, and why — null if never reassigned. */
  assignedByName: string | null;
  assignedAt: string | null;
  assignmentReason: string | null;
  /**
   * Ready-made headline, e.g. "MISSING KES 500 — WAITER",
   * "CASHIER SHORTAGE — KES 500" or "DISCREPANCY — MANAGER REVIEW REQUIRED".
   */
  headline: string;
  /** Plain-language "why this person" — or why nobody can be named yet. */
  accountabilityExplanation: string;
  /** Current status of the bill this is about (it may have been paid since). */
  billStatus: BillStatus | null;
  shiftNumber: number | null;
  /** The payments behind the gap: the bill's payments, or the shift rail's. */
  affectedTransactions: ReconciliationTransactionRow[];

  // ── Shortage accountability (2026-09-13) ───────────────────────────
  /** Finer workflow position than `status`, which keeps its old meaning. */
  stage: ShortageStage;
  /**
   * The money at stake, as a positive figure: |difference| for a shortage,
   * "0" for an overage (nothing is owed, so nothing can be assigned).
   */
  shortageAmount: string;
  /** Who owes what. Empty until a manager names someone; more than one row is a shared responsibility. */
  assignments: ShortageAssignmentDto[];
  /** Sum of the assignments. Never more than shortageAmount. */
  assignedTotal: string;
  /** shortageAmount - assignedTotal: the part nobody has been held to yet. */
  unassignedAmount: string;
  /** True once every assignment carries a signature. False when there are none. */
  fullySigned: boolean;
  reviewedByName: string | null;
  reviewedAt: string | null;
  postedByName: string | null;
  postedAt: string | null;

  // ── Recovery and write-off (2026-09-13) ────────────────────────────
  recoveries: ShortageRecoveryDto[];
  writeOffs: ShortageWriteOffDto[];
  /** Paid back by the people held responsible. Never counted as revenue. */
  staffRecovered: string;
  /** Settled by the customer through the ordinary payment path. Revenue, on the day it arrived. */
  customerRecovered: string;
  writtenOff: string;
  /**
   * What is still unaccounted for: shortage − staff recoveries − customer
   * payments − write-offs, never below zero. This is the restaurant's
   * remaining loss, and is NOT the same number as what the customer owes.
   */
  accountabilityOutstanding: string;
  /**
   * What the CUSTOMER still owes on the bill, read live from the bill and
   * its payments. Deliberately separate: a member of staff repaying their
   * share does not pay the customer's bill, and this number does not move
   * when they do. Null when the shortage isn't tied to a bill.
   */
  customerOutstanding: string | null;
}

export interface ShiftReportDto {
  shift: ShiftDto;
  status: "BALANCED" | "OVERRIDDEN";
  cashSales: string;
  mpesaPaybill: string;
  mpesaSendMoney: string;
  mpesaPochi: string;
  /**
   * M-Pesa taken at the counter for an online order (§ online settlement,
   * 2026-09-19). Ordinary M-Pesa money on a rail of its own, listed here
   * for the same reason the other three are: without it the four M-Pesa
   * lines would not add up to the M-Pesa inside Total Sales, and the
   * difference would read as money gone missing.
   */
  mpesaOnline: string;
  cardSales: string;
  /**
   * Online orders settled on this shift that were already paid on the
   * platform. Included in totalSales because the cashier really did ring
   * them up, but excluded from every reconciliation rail — none of that
   * money was ever in the drawer to count.
   *
   * Not to be confused with mpesaOnline (or Online Cash / Online Card),
   * which IS money the cashier took at the counter for an online order.
   */
  onlineSales: string;
  totalSales: string;
  paidOrders: number;
  cancelledOrders: number;
  discountsTotal: string;
  pendingBillsCount: number;
  /** Expected / actual / difference per rail, as counted when the shift closed. */
  reconciliation: MethodReconciliationRow[];
  refundsTotal: string;
  /** Discrepancies on this shift still waiting for a manager's decision. */
  openDiscrepanciesCount: number;
}
