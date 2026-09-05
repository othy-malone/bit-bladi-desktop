import type {
  BillStatus,
  CancellationStatus,
  DiscountType,
  KitchenStatus,
  OrderStatus,
  PaymentMethodCode,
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
  } | null;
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
  ip: string;
  port: number;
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
