import type {
  AnalyticsPeriod,
  BillStatus,
  CancellationStatus,
  DiscountType,
  ExpensePaymentMethod,
  InventoryTxType,
  KitchenStatus,
  OrderStatus,
  PaymentMethodCode,
  PrinterConnectionType,
  PrinterType,
  Role,
  ShiftStatus,
  TableStatus,
} from "./enums.js";

/** User shape safe to send to clients — never includes pinHash. */
export interface PublicUser {
  id: string;
  name: string;
  email: string;
  role: Role;
  isActive: boolean;
}

/** Staff sign in with a PIN, not an email/password — see authService.loginWithPin. */
export interface LoginRequestBody {
  pin: string;
}

export interface LoginResponseBody {
  user: PublicUser;
  accessToken: string;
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
  isAvailable: boolean;
}

export interface CategoryDto {
  id: string;
  name: string;
  sortOrder: number;
  items: MenuItemDto[];
}

// ── Tables & Orders ──────────────────────────────────────────────────

export interface OrderItemDto {
  id: string;
  menuItemId: string;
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

export interface TableDto {
  id: string;
  number: string;
  capacity: number;
  status: TableStatus;
  isActive: boolean;
  notes: string | null;
  activeSession: {
    id: string;
    openedAt: string;
    orders: OrderDto[];
    billPrintedAt: string | null;
    billPrintedByName: string | null;
    billReprintCount: number;
    billPrintFailedAt: string | null;
    /** Why the most recent bill print attempt failed; null once it succeeds, or if it never failed. */
    billPrintFailReason: string | null;
  } | null;
}

export interface PrintBillResponseBody {
  success: boolean;
  reason: string | null;
  table: TableDto;
}

export interface CreateOrderResponseBody {
  order: OrderDto;
  table: TableDto;
}

export interface FindOrderByNumberResponseBody {
  order: OrderDto;
  tableId: string;
  tableNumber: string;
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
  amount: string;
  cashierName: string;
  createdAt: string;
  receipt: ReceiptDto | null;
  voidedAt: string | null;
  voidedByName: string | null;
  voidReason: string | null;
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
  grandTotal: string | null;
  openingCash: string;
  expectedCash: string | null;
  actualCashCounted: string | null;
  cashDifference: string | null;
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
  count: number;
  totalAmount: string;
}

export interface PaymentReportRow {
  methodCode: PaymentMethodCode;
  total: string;
  count: number;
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
  paymentMethod: PaymentMethodCode;
  reason: string;
  note: string | null;
  recordedByName: string;
  createdAt: string;
  voidedAt: string | null;
  voidedByName: string | null;
  voidReason: string | null;
}

// ── Inventory (Owner/Manager stock tracking) ────────────────────────

export interface InventoryItemDto {
  id: string;
  name: string;
  unit: string;
  quantityOnHand: string;
  lowStockThreshold: string;
  isLowStock: boolean;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface InventoryTransactionDto {
  id: string;
  inventoryItemId: string;
  inventoryItemName: string;
  type: InventoryTxType;
  quantity: string;
  note: string | null;
  recordedByName: string;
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

export interface RestaurantSettingsDto {
  name: string;
  phone: string;
  address: string;
  hours: Record<string, string>;
  socials: Record<string, string>;
}

// ── Database backups ─────────────────────────────────────────────────

export interface BackupInfoDto {
  fileName: string;
  /** ISO timestamp */
  createdAt: string;
  sizeBytes: number;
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
  billPrintedAt: string | null;
  paymentStatus: "NOT_CONFIRMED" | "PARTIALLY_PAID";
  createdAt: string;
}

export interface ShiftBalanceDto {
  expectedCash: string;
  cashCounted: string | null;
  cashDifference: string | null;
  isCashBalanced: boolean;
  pendingBills: PendingBillRow[];
  invalidPaymentsCount: number;
  canCloseOrPrint: boolean;
  blockReasons: string[];
}

export interface ShiftReportDto {
  shift: ShiftDto;
  status: "BALANCED" | "OVERRIDDEN";
  cashSales: string;
  mpesaPaybill: string;
  mpesaSendMoney: string;
  mpesaPochi: string;
  cardSales: string;
  totalSales: string;
  paidOrders: number;
  cancelledOrders: number;
  discountsTotal: string;
  pendingBillsCount: number;
}
