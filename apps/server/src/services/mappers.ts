import type {
  Bill,
  BillOrder,
  BusinessDay,
  CancellationRequest,
  CashierShift,
  CashWithdrawal,
  Category,
  Discount,
  Expense,
  ExpenseCategory,
  InventoryCategory,
  InventoryItem,
  InventoryTransaction,
  MenuItemIngredient,
  KitchenOrder,
  KitchenOrderItem,
  MenuItem,
  Order,
  OrderItem,
  Payment,
  PaymentDiscrepancy,
  PaymentMethod,
  Printer,
  Receipt,
  RefundRequest,
  RestaurantTable,
  ShortageAssignment,
  ShortageRecovery,
  ShortageWriteOff,
  TableSession,
  User,
} from "@prisma/client";
import type { Prisma } from "@prisma/client";
import type {
  ActiveSessionDto,
  BillDto,
  BillStatus,
  BusinessDayDto,
  CancellationRequestDto,
  CancellationStatus,
  CashWithdrawalDto,
  CategoryDto,
  DiscountDto,
  DiscountType,
  ExpenseCategoryDto,
  ExpenseDto,
  ExpensePaymentMethod,
  InventoryCategoryDto,
  InventoryItemDto,
  InventoryTransactionDto,
  AnyInventoryTxType,
  ManagedCategoryDto,
  ManagedMenuItemDto,
  KitchenOrderDto,
  KitchenStatus,
  MenuItemDto,
  OrderDto,
  OrderItemDto,
  DrawerPaymentMethodCode,
  OrderStatus,
  OrderType,
  PaymentDiscrepancyDto,
  PaymentDto,
  PaymentMethodCode,
  DiscrepancyAccountability,
  DiscrepancyStatus,
  PrinterDto,
  PrinterConnectionType,
  PrinterType,
  ReceiptDto,
  ReconciliationTransactionRow,
  RefundRequestDto,
  RefundStatus,
  Role,
  ShiftDto,
  ShiftStatus,
  ShortageAssignmentDto,
  ShortageRecoveryDto,
  ShortageRecoverySource,
  ShortageStage,
  OnlineOrderDto,
  OnlineOrderSummaryDto,
  ShortageWriteOffDto,
  TableDto,
  TableStatus,
} from "@bit-bladi/types";
import { netPaymentAmount, sumNetPayments } from "../domain/paymentMath.js";
import { computeShortageBalance, remainingForPerson } from "../domain/shortageBalance.js";

/**
 * `availability` is inventoryService.computeMenuAvailability's result
 * (sellable count per stock-tracked dish). A dish missing from it doesn't
 * track stock and is never out of stock. Callers that don't pass it get
 * isOutOfStock: false — only the menu reads decide what staff can sell.
 */
export function toMenuItemDto(item: MenuItem, availability?: Map<string, number>): MenuItemDto {
  const available = availability?.get(item.id);
  return {
    id: item.id,
    name: item.name,
    description: item.description,
    price: item.price.toString(),
    imageUrl: item.imageUrl,
    isAvailable: item.isAvailable,
    isOutOfStock: available !== undefined && available < 1,
  };
}

/**
 * Manager-only variant — adds the stock linkage MenuItemDto deliberately
 * omits, because GET /menu is unauthenticated (see menu.routes.ts) and must
 * not publish which stock item each dish draws from.
 */
export type MenuItemWithRecipe = MenuItem & {
  ingredients?: (MenuItemIngredient & { inventoryItem: InventoryItem })[];
};

export function toManagedMenuItemDto(item: MenuItemWithRecipe, availability?: Map<string, number>): ManagedMenuItemDto {
  const lines = item.ingredients ?? [];
  return {
    ...toMenuItemDto(item, availability),
    ingredients: lines.map((line) => ({
      inventoryItemId: line.inventoryItemId,
      inventoryItemName: line.inventoryItem.name,
      unit: line.inventoryItem.unit,
      quantityPerSale: line.quantityPerSale.toString(),
      isTracking: line.inventoryItem.isActive,
    })),
    availableQuantity: availability?.get(item.id) ?? null,
    // TRACKED means the whole recipe deducts — every line of it.
    //
    // ANY line on a deactivated stock item makes the dish BROKEN, not only
    // a recipe made entirely of them (which is what this used to check). A
    // dish with one live line and one dead one still badged as tracked
    // while under-deducting that ingredient on every single sale, silently
    // — the same invisible failure BROKEN exists to surface, hidden behind
    // a reassuring label. isTracking on each line says which ones are dead.
    stockLinkStatus:
      lines.length === 0 ? "NOT_LINKED" : lines.every((l) => l.inventoryItem.isActive) ? "TRACKED" : "BROKEN",
  };
}

export function toManagedCategoryDto(
  category: Category & { menuItems: MenuItemWithRecipe[] },
  availability?: Map<string, number>
): ManagedCategoryDto {
  return {
    id: category.id,
    name: category.name,
    sortOrder: category.sortOrder,
    items: category.menuItems.map((item) => toManagedMenuItemDto(item, availability)),
  };
}

export function toCategoryDto(
  category: Category & { menuItems: MenuItem[] },
  availability?: Map<string, number>
): CategoryDto {
  return {
    id: category.id,
    name: category.name,
    sortOrder: category.sortOrder,
    items: category.menuItems.map((item) => toMenuItemDto(item, availability)),
  };
}

export function toOrderItemDto(item: OrderItem): OrderItemDto {
  return {
    id: item.id,
    menuItemId: item.menuItemId,
    name: item.nameSnapshot,
    price: item.priceSnapshot.toString(),
    quantity: item.quantity,
    notes: item.notes,
  };
}

type OrderWithRelations = Order & {
  items: OrderItem[];
  waiter: User;
  kitchenOrder: KitchenOrder | null;
};

export function toOrderDto(order: OrderWithRelations): OrderDto {
  return {
    id: order.id,
    orderNumber: order.orderNumber,
    status: order.status as OrderStatus,
    subtotal: order.subtotal.toString(),
    discountTotal: order.discountTotal.toString(),
    taxTotal: order.taxTotal.toString(),
    total: order.total.toString(),
    notes: order.notes,
    createdAt: order.createdAt.toISOString(),
    waiterName: order.waiter.name,
    items: order.items.map(toOrderItemDto),
    kitchenOrderId: order.kitchenOrder?.id ?? null,
    kotPrintedAt: order.kitchenOrder?.printedAt ? order.kitchenOrder.printedAt.toISOString() : null,
    kotPrintFailedAt: order.kitchenOrder?.printFailedAt
      ? order.kitchenOrder.printFailedAt.toISOString()
      : null,
    kotPrintFailReason: order.kitchenOrder?.printFailReason ?? null,
  };
}

type SessionWithRelations = TableSession & {
  orders: OrderWithRelations[];
  billPrintedBy: User | null;
};

type TableWithRelations = RestaurantTable & {
  sessions: SessionWithRelations[];
};

/**
 * One live session, whether it belongs to a dine-in table or to an online
 * order. Shared by both so an online order drives the same order screen as a
 * table, with no second shape to keep in step.
 */
export function toActiveSessionDto(session: SessionWithRelations): ActiveSessionDto {
  return {
    id: session.id,
    openedAt: session.openedAt.toISOString(),
    orders: session.orders.map(toOrderDto),
    billPrintedAt: session.billPrintedAt ? session.billPrintedAt.toISOString() : null,
    billPrintedByName: session.billPrintedBy?.name ?? null,
    billReprintCount: session.billReprintCount,
    billPrintFailedAt: session.billPrintFailedAt ? session.billPrintFailedAt.toISOString() : null,
    billPrintFailReason: session.billPrintFailReason,
    customerName: session.customerName,
    customerPhone: session.customerPhone,
    deliveryAddress: session.deliveryAddress,
    riderInfo: session.riderInfo,
    deliveryNotes: session.deliveryNotes,
  };
}

export function toTableDto(table: TableWithRelations): TableDto {
  const activeSession = table.sessions[0];
  return {
    id: table.id,
    number: table.number,
    capacity: table.capacity,
    status: table.status as TableStatus,
    isActive: table.isActive,
    notes: table.notes,
    kind: table.kind as OrderType,
    activeSession: activeSession ? toActiveSessionDto(activeSession) : null,
  };
}

/** One online order, shaped so the order screen can drive it like a table. */
export function toOnlineOrderDto(
  session: SessionWithRelations & { table: RestaurantTable }
): OnlineOrderDto {
  return {
    sessionId: session.id,
    tableId: session.table.id,
    tableNumber: session.table.number,
    session: toActiveSessionDto(session),
  };
}

/**
 * A row in the open-orders list behind the ONLINE tile. Cancelled/voided
 * orders are excluded from the total for the same reason
 * billService.recomputeBillTotal excludes them — they are still on the order
 * for transparency but nothing is owed for them.
 */
export function toOnlineOrderSummaryDto(
  session: SessionWithRelations & {
    bills: { billNumber: number; payments?: (Payment & { method: PaymentMethod })[] }[];
  }
): OnlineOrderSummaryDto {
  const liveOrders = session.orders.filter((o) => o.status !== "CANCELLED" && o.status !== "VOIDED");
  // What the cashier actually tapped, deduplicated and in the order the
  // payments were taken — the channel when there is one ("M-Pesa Paybill"),
  // otherwise the method's own label. Voided payments are left out: they
  // record a correction, not money that arrived.
  const paymentMethods = [
    ...new Set(
      (session.bills[0]?.payments ?? [])
        .filter((p) => !p.voidedAt)
        .map((p) => p.channel ?? p.method.label)
    ),
  ];
  return {
    sessionId: session.id,
    orderNumbers: session.orders.map((o) => o.orderNumber),
    total: liveOrders.reduce((sum, o) => sum + Number(o.total), 0).toFixed(2),
    paymentMethods,
    customerName: session.customerName,
    customerPhone: session.customerPhone,
    deliveryAddress: session.deliveryAddress,
    billPrintedAt: session.billPrintedAt ? session.billPrintedAt.toISOString() : null,
    billNumber: session.bills[0]?.billNumber ?? session.billNumber,
    waiterName: session.orders[0]?.waiter.name ?? null,
    openedAt: session.openedAt.toISOString(),
  };
}

type KitchenOrderWithRelations = KitchenOrder & {
  items: KitchenOrderItem[];
  order: Order & { waiter: User; tableSession: TableSession & { table: RestaurantTable } };
};

export function toKitchenOrderDto(kitchenOrder: KitchenOrderWithRelations): KitchenOrderDto {
  return {
    id: kitchenOrder.id,
    orderId: kitchenOrder.orderId,
    orderNumber: kitchenOrder.order.orderNumber,
    status: kitchenOrder.status as KitchenStatus,
    tableNumber: kitchenOrder.order.tableSession.table.number,
    waiterName: kitchenOrder.order.waiter.name,
    createdAt: kitchenOrder.createdAt.toISOString(),
    printedAt: kitchenOrder.printedAt ? kitchenOrder.printedAt.toISOString() : null,
    printFailedAt: kitchenOrder.printFailedAt ? kitchenOrder.printFailedAt.toISOString() : null,
    printFailReason: kitchenOrder.printFailReason ?? null,
    items: kitchenOrder.items.map((item) => ({
      name: item.name,
      quantity: item.quantity,
      notes: item.notes,
    })),
  };
}

type CancellationRequestWithRelations = CancellationRequest & {
  order: Order & { tableSession: TableSession & { table: RestaurantTable }; waiter: User };
  requestedBy: User;
  decidedBy: User | null;
};

export function toCancellationRequestDto(
  request: CancellationRequestWithRelations
): CancellationRequestDto {
  return {
    id: request.id,
    orderId: request.orderId,
    orderNumber: request.order.orderNumber,
    tableNumber: request.order.tableSession.table.number,
    orderTotal: request.order.total.toString(),
    requestedByName: request.requestedBy.name,
    reason: request.reason,
    status: request.status as CancellationStatus,
    decidedByName: request.decidedBy?.name ?? null,
    decidedAt: request.decidedAt ? request.decidedAt.toISOString() : null,
    createdAt: request.createdAt.toISOString(),
  };
}

export function toBusinessDayDto(day: BusinessDay & { openedBy: User; closedBy: User | null }): BusinessDayDto {
  return {
    id: day.id,
    openedAt: day.openedAt.toISOString(),
    closedAt: day.closedAt ? day.closedAt.toISOString() : null,
    isClosed: day.isClosed,
    openedByName: day.openedBy.name,
    closedByName: day.closedBy?.name ?? null,
    cashTotal: day.cashTotal ? day.cashTotal.toString() : null,
    mpesaTotal: day.mpesaTotal ? day.mpesaTotal.toString() : null,
    cardTotal: day.cardTotal ? day.cardTotal.toString() : null,
    onlineTotal: day.onlineTotal ? day.onlineTotal.toString() : null,
    grandTotal: day.grandTotal ? day.grandTotal.toString() : null,
    openingCash: day.openingCash.toString(),
    expectedCash: day.expectedCash ? day.expectedCash.toString() : null,
    actualCashCounted: day.actualCashCounted ? day.actualCashCounted.toString() : null,
    cashDifference: day.cashDifference !== null ? day.cashDifference.toString() : null,
  };
}

export function toExpenseCategoryDto(category: ExpenseCategory): ExpenseCategoryDto {
  return { id: category.id, name: category.name, isDefault: category.isDefault };
}

export function toExpenseDto(
  expense: Expense & { category: ExpenseCategory; recordedBy: User; voidedBy: User | null }
): ExpenseDto {
  return {
    id: expense.id,
    amount: expense.amount.toString(),
    categoryId: expense.categoryId,
    categoryName: expense.category.name,
    description: expense.description,
    paymentMethod: expense.paymentMethod as ExpensePaymentMethod,
    note: expense.note,
    recordedByName: expense.recordedBy.name,
    createdAt: expense.createdAt.toISOString(),
    voidedAt: expense.voidedAt ? expense.voidedAt.toISOString() : null,
    voidedByName: expense.voidedBy?.name ?? null,
    voidReason: expense.voidReason,
  };
}

export function toCashWithdrawalDto(
  withdrawal: CashWithdrawal & { recordedBy: User; voidedBy: User | null }
): CashWithdrawalDto {
  return {
    id: withdrawal.id,
    amount: withdrawal.amount.toString(),
    paymentMethod: withdrawal.paymentMethod as DrawerPaymentMethodCode,
    reason: withdrawal.reason,
    note: withdrawal.note,
    recordedByName: withdrawal.recordedBy.name,
    createdAt: withdrawal.createdAt.toISOString(),
    voidedAt: withdrawal.voidedAt ? withdrawal.voidedAt.toISOString() : null,
    voidedByName: withdrawal.voidedBy?.name ?? null,
    voidReason: withdrawal.voidReason,
  };
}

export type ShortageAssignmentWithPeople = ShortageAssignment & {
  user: User;
  assignedBy: User;
  acknowledgedBy: User | null;
};

export type DiscrepancyWithContext = PaymentDiscrepancy & {
  bill: (Bill & { tableSession: TableSession & { table: RestaurantTable } }) | null;
  shift: CashierShift | null;
  waiter: User | null;
  cashier: User | null;
  createdBy: User;
  resolvedBy: User | null;
  assignedBy: User | null;
  reviewedBy?: User | null;
  postedBy?: User | null;
  assignments?: ShortageAssignmentWithPeople[];
  recoveries?: (ShortageRecovery & {
    paidByUser: User | null;
    receivedBy: User;
    /** A voided customer payment is money that went back out — it stops counting. */
    payment?: { voidedAt: Date | null } | null;
  })[];
  writeOffs?: (ShortageWriteOff & { authorizedBy: User })[];
  /** Live customer-side balance, computed by the caller from the bill's own payments. */
  customerOutstanding?: number | null;
};

/**
 * The money at stake as a positive figure. An overage is not a shortage:
 * nobody owes it, so there is nothing to assign and this reads 0.
 */
export function shortageAmountOf(row: { difference: Prisma.Decimal | number | string }): number {
  const diff = Number(row.difference);
  return diff < 0 ? Math.abs(diff) : 0;
}

/**
 * The legacy WAITER | CASHIER | UNASSIGNED bucket, derived from the
 * per-person assignments so the old field stays truthful without being
 * typed in twice. The existing shift-close gate, /my-accountability and
 * the headline all keep reading it.
 *
 * One assignee maps to their own role's bucket; a shared responsibility
 * maps to the bucket of the largest share, because the bucket can only
 * hold one value and the biggest share is the least misleading answer.
 * Ties go to the first assigned. A role with no bucket of its own
 * (MANAGER, OWNER) reads UNASSIGNED — the assignments carry the real
 * answer, and pretending a manager is "the waiter" would be worse.
 */
export function deriveAccountabilityBucket(
  assignments: { amount: Prisma.Decimal | number; user: { role: string }; assignedAt: Date }[]
): DiscrepancyAccountability {
  if (assignments.length === 0) return "UNASSIGNED";
  const ranked = [...assignments].sort(
    (a, b) => Number(b.amount) - Number(a.amount) || a.assignedAt.getTime() - b.assignedAt.getTime()
  );
  const role = ranked[0]!.user.role;
  if (role === "WAITER") return "WAITER";
  if (role === "CASHIER") return "CASHIER";
  return "UNASSIGNED";
}

export function toShortageRecoveryDto(
  row: ShortageRecovery & { paidByUser: User | null; receivedBy: User }
): ShortageRecoveryDto {
  return {
    id: row.id,
    amount: row.amount.toString(),
    source: row.source as ShortageRecoverySource,
    methodCode: row.methodCode,
    reference: row.reference,
    note: row.note,
    paidByName: row.paidByUser?.name ?? null,
    paidByRole: (row.paidByUser?.role as Role | undefined) ?? null,
    paymentId: row.paymentId,
    receivedByName: row.receivedBy.name,
    createdAt: row.createdAt.toISOString(),
  };
}

export function toShortageWriteOffDto(row: ShortageWriteOff & { authorizedBy: User }): ShortageWriteOffDto {
  return {
    id: row.id,
    amount: row.amount.toString(),
    reason: row.reason,
    authorizedByName: row.authorizedBy.name,
    createdAt: row.createdAt.toISOString(),
  };
}

export function toShortageAssignmentDto(
  row: ShortageAssignmentWithPeople,
  remaining = Number(row.amount)
): ShortageAssignmentDto {
  return {
    id: row.id,
    remaining: remaining.toString(),
    userId: row.userId,
    userName: row.user.name,
    // Read live from the User row, never stored on the assignment: if
    // someone is promoted the debt stays theirs and the label stays right.
    userRole: row.user.role as Role,
    userIsActive: row.user.isActive,
    amount: row.amount.toString(),
    assignedByName: row.assignedBy.name,
    assignedAt: row.assignedAt.toISOString(),
    reason: row.reason,
    acknowledgedAt: row.acknowledgedAt ? row.acknowledgedAt.toISOString() : null,
    acknowledgedByName: row.acknowledgedBy?.name ?? null,
  };
}

function kes(amount: number): string {
  return `KES ${Math.abs(amount).toFixed(2).replace(/\.00$/, "")}`;
}

/**
 * The one-line headline a manager reads first. Built here so every screen
 * says it the same way:
 *   WAITER     → "MISSING KES 500 — WAITER"
 *   CASHIER    → "CASHIER SHORTAGE — KES 500"
 *   UNASSIGNED → "DISCREPANCY — MANAGER REVIEW REQUIRED"
 * An overage (more arrived than expected) says OVERAGE instead, and a
 * resolved one is prefixed RESOLVED so it can never be mistaken for open.
 */
function discrepancyHeadline(row: PaymentDiscrepancy): string {
  const diff = Number(row.difference);
  const owner = row.resolvedAccountability ?? row.accountability;
  let core: string;
  if (owner === "UNASSIGNED") {
    core = "DISCREPANCY — MANAGER REVIEW REQUIRED";
  } else if (diff < 0) {
    core = owner === "CASHIER" ? `CASHIER SHORTAGE — ${kes(diff)}` : `MISSING ${kes(diff)} — ${owner}`;
  } else {
    core = owner === "CASHIER" ? `CASHIER OVERAGE — ${kes(diff)}` : `OVERAGE ${kes(diff)} — ${owner}`;
  }
  return row.status === "RESOLVED" ? `RESOLVED — ${core}` : core;
}

/** Why this person carries it — shown next to every discrepancy, so nobody is blamed without a stated basis. */
function accountabilityExplanation(row: DiscrepancyWithContext): string {
  const owner = row.resolvedAccountability ?? row.accountability;
  if (owner === "WAITER") {
    return `Assigned to ${row.waiter?.name ?? "the waiter"}, the waiter who served ${
      row.bill ? `table ${row.bill.tableSession.table.number}` : "this bill"
    } and was responsible for collecting or confirming its payment.`;
  }
  if (owner === "CASHIER") {
    return row.billId
      ? `Linked to ${row.cashier?.name ?? "the cashier"}, the cashier who recorded the payment on this bill.`
      : `Linked to ${row.cashier?.name ?? "the cashier"}, who held this shift's cash drawer.`;
  }
  return "The transaction records do not show who handled this money, so nobody is blamed automatically — a manager must review it and decide.";
}

/** The accountability half of the DTO, kept together so the shape is obvious. */
function shortageFields(row: DiscrepancyWithContext) {
  const assignments = row.assignments ?? [];
  const shortage = shortageAmountOf(row);
  const assignedTotal = assignments.reduce((sum, a) => sum + Number(a.amount), 0);

  // Recoveries whose payment was later voided are kept in the list below
  // — the history of what happened stays — but are excluded from every
  // figure, because that money is no longer in the restaurant's hands.
  const recoveryLines = (row.recoveries ?? [])
    .filter((r) => !r.payment?.voidedAt)
    .map((r) => ({
      amount: Number(r.amount),
      source: r.source as ShortageRecoverySource,
      paidByUserId: r.paidByUserId,
    }));
  const writeOffLines = (row.writeOffs ?? []).map((w) => ({ amount: Number(w.amount) }));
  const assignmentLines = assignments.map((a) => ({ userId: a.userId, amount: Number(a.amount) }));
  const balance = computeShortageBalance(shortage, recoveryLines, writeOffLines);

  return {
    stage: row.stage as ShortageStage,
    shortageAmount: shortage.toString(),
    assignments: assignments.map((a) =>
      toShortageAssignmentDto(a, remainingForPerson(a.userId, assignmentLines, recoveryLines, writeOffLines))
    ),
    recoveries: (row.recoveries ?? []).map(toShortageRecoveryDto),
    writeOffs: (row.writeOffs ?? []).map(toShortageWriteOffDto),
    staffRecovered: balance.staffRecovered.toString(),
    customerRecovered: balance.customerRecovered.toString(),
    writtenOff: balance.writtenOff.toString(),
    accountabilityOutstanding: balance.outstanding.toString(),
    customerOutstanding: row.customerOutstanding === undefined || row.customerOutstanding === null
      ? null
      : row.customerOutstanding.toString(),
    assignedTotal: assignedTotal.toString(),
    // Rounded to 2dp so a shared split of an odd amount doesn't leave
    // 0.000000001 outstanding and block a RECOVERED transition later.
    unassignedAmount: Math.max(0, Math.round((shortage - assignedTotal) * 100) / 100).toString(),
    fullySigned: assignments.length > 0 && assignments.every((a) => a.acknowledgedAt !== null),
    reviewedByName: row.reviewedBy?.name ?? null,
    reviewedAt: row.reviewedAt ? row.reviewedAt.toISOString() : null,
    postedByName: row.postedBy?.name ?? null,
    postedAt: row.postedAt ? row.postedAt.toISOString() : null,
  };
}

export function toPaymentDiscrepancyDto(
  row: DiscrepancyWithContext,
  affectedTransactions: ReconciliationTransactionRow[] = []
): PaymentDiscrepancyDto {
  return {
    id: row.id,
    billId: row.billId,
    billNumber: row.bill?.billNumber ?? null,
    tableNumber: row.bill?.tableSession.table.number ?? null,
    waiterId: row.waiterId,
    waiterName: row.waiter?.name ?? null,
    cashierId: row.cashierId,
    cashierName: row.cashier?.name ?? null,
    shiftId: row.shiftId,
    methodCode: row.methodCode,
    channel: row.channel,
    expectedAmount: row.expectedAmount.toString(),
    actualAmount: row.actualAmount.toString(),
    difference: row.difference.toString(),
    accountability: row.accountability as DiscrepancyAccountability,
    reason: row.reason,
    status: row.status as DiscrepancyStatus,
    createdByName: row.createdBy.name,
    createdAt: row.createdAt.toISOString(),
    resolvedByName: row.resolvedBy?.name ?? null,
    resolvedAt: row.resolvedAt ? row.resolvedAt.toISOString() : null,
    ...shortageFields(row),
    resolutionReason: row.resolutionReason,
    resolvedAccountability: (row.resolvedAccountability as DiscrepancyAccountability | null) ?? null,
    assignedByName: row.assignedBy?.name ?? null,
    assignedAt: row.assignedAt ? row.assignedAt.toISOString() : null,
    assignmentReason: row.assignmentReason,
    headline: discrepancyHeadline(row),
    accountabilityExplanation: accountabilityExplanation(row),
    billStatus: (row.bill?.status as BillStatus | undefined) ?? null,
    shiftNumber: row.shift?.shiftNumber ?? null,
    affectedTransactions,
  };
}

/** The original waiter of a bill: whoever sent its first order. Sorted, not array order, so it never drifts. */
export function originalWaiter(orders: { order: { createdAt: Date; waiterId: string; waiter?: User } }[]) {
  const first = [...orders].sort((a, b) => a.order.createdAt.getTime() - b.order.createdAt.getTime())[0];
  return first ? { id: first.order.waiterId, name: first.order.waiter?.name ?? null } : null;
}

export type TransactionPayment = Payment & {
  method: PaymentMethod;
  cashier: User;
  confirmedBy: User | null;
  refunds: RefundRequest[];
  bill: Bill & {
    tableSession: TableSession & { table: RestaurantTable };
    orders: (BillOrder & { order: Order & { waiter: User } })[];
  };
};

/** Prisma include that yields a TransactionPayment — shared by shift reconciliation and discrepancies. */
export const transactionPaymentInclude = {
  method: true,
  cashier: true,
  confirmedBy: true,
  refunds: true,
  bill: { include: { tableSession: { include: { table: true } }, orders: { include: { order: { include: { waiter: true } } } } } },
} as const;

export function toReconciliationTransactionRow(payment: TransactionPayment): ReconciliationTransactionRow {
  const refunded = payment.refunds
    .filter((r) => r.status === "COMPLETED")
    .reduce((sum, r) => sum + Number(r.amount), 0);
  return {
    paymentId: payment.id,
    billId: payment.billId,
    billNumber: payment.bill.billNumber,
    tableNumber: payment.bill.tableSession.table.number,
    waiterName: originalWaiter(payment.bill.orders)?.name ?? null,
    cashierId: payment.cashierId,
    cashierName: payment.cashier.name,
    confirmedByName: payment.confirmedBy?.name ?? null,
    confirmedAt: payment.confirmedAt ? payment.confirmedAt.toISOString() : null,
    methodCode: payment.method.code as PaymentMethodCode,
    channel: payment.channel,
    reference: payment.reference,
    // Tendered minus change: what this payment actually left on the rail.
    expected: netPaymentAmount(payment).toFixed(2),
    refunded: refunded.toFixed(2),
    createdAt: payment.createdAt.toISOString(),
  };
}

export type RefundWithContext = RefundRequest & {
  payment: Payment & { method: PaymentMethod; cashier: User };
  bill: Bill & {
    tableSession: TableSession & { table: RestaurantTable };
    orders: (BillOrder & { order: Order & { waiter: User } })[];
  };
  requestedBy: User;
  decidedBy: User | null;
  completedBy: User | null;
};

export function toRefundRequestDto(refund: RefundWithContext): RefundRequestDto {
  return {
    id: refund.id,
    paymentId: refund.paymentId,
    billId: refund.billId,
    billNumber: refund.bill.billNumber,
    tableNumber: refund.bill.tableSession.table.number,
    waiterName: originalWaiter(refund.bill.orders)?.name ?? null,
    paymentCashierName: refund.payment.cashier.name,
    methodCode: refund.payment.method.code as PaymentMethodCode,
    channel: refund.payment.channel,
    paymentAmount: netPaymentAmount(refund.payment).toString(),
    amount: refund.amount.toString(),
    reason: refund.reason,
    status: refund.status as RefundStatus,
    requestedByName: refund.requestedBy.name,
    createdAt: refund.createdAt.toISOString(),
    decidedByName: refund.decidedBy?.name ?? null,
    decidedAt: refund.decidedAt ? refund.decidedAt.toISOString() : null,
    decisionReason: refund.decisionReason,
    completedByName: refund.completedBy?.name ?? null,
    completedAt: refund.completedAt ? refund.completedAt.toISOString() : null,
  };
}

export function toInventoryCategoryDto(category: InventoryCategory): InventoryCategoryDto {
  return { id: category.id, name: category.name, sortOrder: category.sortOrder, isDefault: category.isDefault };
}

/**
 * `_count.recipeLines` comes from the callers that ask Prisma for it (the
 * Stock list and every write that returns an item). Absent — a caller that
 * didn't need it — it reads as 0, which only ever under-reports the
 * deactivation warning; the API's own guard re-checks against the database
 * rather than trusting this number.
 */
export function toInventoryItemDto(
  item: InventoryItem & { category?: InventoryCategory | null; _count?: { recipeLines: number } }
): InventoryItemDto {
  return {
    id: item.id,
    name: item.name,
    unit: item.unit,
    categoryId: item.categoryId,
    categoryName: item.category?.name ?? null,
    quantityOnHand: item.quantityOnHand.toString(),
    lowStockThreshold: item.lowStockThreshold.toString(),
    isLowStock: Number(item.quantityOnHand) <= Number(item.lowStockThreshold),
    isOutOfStock: Number(item.quantityOnHand) <= 0,
    isActive: item.isActive,
    usedInRecipeCount: item._count?.recipeLines ?? 0,
    createdAt: item.createdAt.toISOString(),
    updatedAt: item.updatedAt.toISOString(),
  };
}

export function toInventoryTransactionDto(
  tx: InventoryTransaction & { inventoryItem: InventoryItem; user: User; order?: { orderNumber: number } | null }
): InventoryTransactionDto {
  return {
    id: tx.id,
    inventoryItemId: tx.inventoryItemId,
    inventoryItemName: tx.inventoryItem.name,
    type: tx.type as AnyInventoryTxType,
    quantity: tx.quantity.toString(),
    note: tx.note,
    recordedByName: tx.user.name,
    orderNumber: tx.order?.orderNumber ?? null,
    createdAt: tx.createdAt.toISOString(),
  };
}

export function toDiscountDto(discount: Discount & { appliedBy: User }): DiscountDto {
  return {
    id: discount.id,
    orderId: discount.orderId,
    type: discount.type as DiscountType,
    value: discount.value.toString(),
    reason: discount.reason,
    appliedByName: discount.appliedBy.name,
    createdAt: discount.createdAt.toISOString(),
  };
}

export function toReceiptDto(receipt: Receipt): ReceiptDto {
  return {
    id: receipt.id,
    paymentId: receipt.paymentId,
    receiptNumber: receipt.receiptNumber,
    printedAt: receipt.printedAt ? receipt.printedAt.toISOString() : null,
    printFailedAt: receipt.printFailedAt ? receipt.printFailedAt.toISOString() : null,
    reprintCount: receipt.reprintCount,
  };
}

type PaymentWithRelations = Payment & {
  method: PaymentMethod;
  cashier: User;
  receipt: Receipt | null;
  voidedBy: User | null;
  confirmedBy?: User | null;
};

export function toPaymentDto(payment: PaymentWithRelations): PaymentDto {
  return {
    id: payment.id,
    billId: payment.billId,
    methodCode: payment.method.code as PaymentMethodCode,
    channel: payment.channel,
    reference: payment.reference,
    // What was actually received (tendered − change). The stored row keeps
    // the tendered figure; both halves are sent alongside for the receipt.
    amount: payment.amount.minus(payment.change).toString(),
    amountTendered: payment.amount.toString(),
    change: payment.change.toString(),
    cashierId: payment.cashierId,
    cashierName: payment.cashier.name,
    confirmedByName: payment.confirmedBy?.name ?? null,
    confirmedAt: payment.confirmedAt ? payment.confirmedAt.toISOString() : null,
    createdAt: payment.createdAt.toISOString(),
    receipt: payment.receipt ? toReceiptDto(payment.receipt) : null,
    voidedAt: payment.voidedAt ? payment.voidedAt.toISOString() : null,
    voidedByName: payment.voidedBy?.name ?? null,
    voidReason: payment.voidReason,
  };
}

type BillWithRelations = Bill & {
  tableSession: TableSession & { table: RestaurantTable };
  orders: (BillOrder & { order: OrderWithRelations })[];
  payments: PaymentWithRelations[];
  refunds?: (RefundRequest & { requestedBy: User; decidedBy: User | null; completedBy: User | null })[];
};

export function toBillDto(bill: BillWithRelations): BillDto {
  const amountPaid = sumNetPayments(bill.payments.filter((p) => !p.voidedAt));
  const total = Number(bill.total);
  const waiter = originalWaiter(bill.orders);

  // Refund rows are joined back onto the bill's own payment/order data
  // instead of a second query per refund.
  const refunds = (bill.refunds ?? []).flatMap((refund) => {
    const payment = bill.payments.find((p) => p.id === refund.paymentId);
    if (!payment) return [];
    return [
      {
        id: refund.id,
        paymentId: refund.paymentId,
        billId: bill.id,
        billNumber: bill.billNumber,
        tableNumber: bill.tableSession.table.number,
        waiterName: waiter?.name ?? null,
        paymentCashierName: payment.cashier.name,
        methodCode: payment.method.code as PaymentMethodCode,
        channel: payment.channel,
        paymentAmount: netPaymentAmount(payment).toString(),
        amount: refund.amount.toString(),
        reason: refund.reason,
        status: refund.status as RefundStatus,
        requestedByName: refund.requestedBy.name,
        createdAt: refund.createdAt.toISOString(),
        decidedByName: refund.decidedBy?.name ?? null,
        decidedAt: refund.decidedAt ? refund.decidedAt.toISOString() : null,
        decisionReason: refund.decisionReason,
        completedByName: refund.completedBy?.name ?? null,
        completedAt: refund.completedAt ? refund.completedAt.toISOString() : null,
      } satisfies RefundRequestDto,
    ];
  });

  return {
    id: bill.id,
    billNumber: bill.billNumber,
    tableSessionId: bill.tableSessionId,
    tableNumber: bill.tableSession.table.number,
    kind: bill.tableSession.table.kind as OrderType,
    waiterId: waiter?.id ?? null,
    waiterName: waiter?.name ?? null,
    status: bill.status as BillStatus,
    total: bill.total.toString(),
    amountPaid: amountPaid.toString(),
    balance: Math.max(0, total - amountPaid).toString(),
    billPrintedAt: bill.tableSession.billPrintedAt ? bill.tableSession.billPrintedAt.toISOString() : null,
    orders: bill.orders.map((billOrder) => toOrderDto(billOrder.order)),
    payments: bill.payments.map(toPaymentDto),
    refunds,
  };
}

type ShiftWithRelations = CashierShift & {
  cashier: User;
  closedBy: User | null;
  overrideBy: User | null;
};

export function toShiftDto(shift: ShiftWithRelations): ShiftDto {
  return {
    id: shift.id,
    shiftNumber: shift.shiftNumber,
    cashierId: shift.cashierId,
    cashierName: shift.cashier.name,
    status: shift.status as ShiftStatus,
    openedAt: shift.openedAt.toISOString(),
    openingCash: shift.openingCash.toString(),
    closedAt: shift.closedAt ? shift.closedAt.toISOString() : null,
    cashCounted: shift.cashCounted !== null ? shift.cashCounted.toString() : null,
    cashDifference: shift.cashDifference !== null ? shift.cashDifference.toString() : null,
    closedByName: shift.closedBy?.name ?? null,
    isOverride: shift.isOverride,
    overrideReason: shift.overrideReason,
    overrideByName: shift.overrideBy?.name ?? null,
    overrideAt: shift.overrideAt ? shift.overrideAt.toISOString() : null,
    reportPrintedAt: shift.reportPrintedAt ? shift.reportPrintedAt.toISOString() : null,
    reportPrintFailedAt: shift.reportPrintFailedAt ? shift.reportPrintFailedAt.toISOString() : null,
  };
}

export function toPrinterDto(printer: Printer): PrinterDto {
  return {
    id: printer.id,
    name: printer.name,
    type: printer.type as PrinterType,
    connectionType: printer.connectionType as PrinterConnectionType,
    ip: printer.ip,
    port: printer.port,
    windowsPrinterName: printer.windowsPrinterName,
    isEnabled: printer.isEnabled,
  };
}
