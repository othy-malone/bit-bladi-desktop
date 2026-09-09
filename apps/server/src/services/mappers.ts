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
  InventoryItem,
  InventoryTransaction,
  KitchenOrder,
  KitchenOrderItem,
  MenuItem,
  Order,
  OrderItem,
  Payment,
  PaymentMethod,
  Printer,
  Receipt,
  RestaurantTable,
  TableSession,
  User,
} from "@prisma/client";
import type {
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
  InventoryItemDto,
  InventoryTransactionDto,
  InventoryTxType,
  KitchenOrderDto,
  KitchenStatus,
  MenuItemDto,
  OrderDto,
  OrderItemDto,
  OrderStatus,
  PaymentDto,
  PaymentMethodCode,
  PrinterDto,
  PrinterConnectionType,
  PrinterType,
  ReceiptDto,
  ShiftDto,
  ShiftStatus,
  TableDto,
  TableStatus,
} from "@bit-bladi/types";

export function toMenuItemDto(item: MenuItem): MenuItemDto {
  return {
    id: item.id,
    name: item.name,
    description: item.description,
    price: item.price.toString(),
    imageUrl: item.imageUrl,
    isAvailable: item.isAvailable,
  };
}

export function toCategoryDto(category: Category & { menuItems: MenuItem[] }): CategoryDto {
  return {
    id: category.id,
    name: category.name,
    sortOrder: category.sortOrder,
    items: category.menuItems.map(toMenuItemDto),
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

type TableWithRelations = RestaurantTable & {
  sessions: (TableSession & { orders: OrderWithRelations[]; billPrintedBy: User | null })[];
};

export function toTableDto(table: TableWithRelations): TableDto {
  const activeSession = table.sessions[0];
  return {
    id: table.id,
    number: table.number,
    capacity: table.capacity,
    status: table.status as TableStatus,
    isActive: table.isActive,
    notes: table.notes,
    activeSession: activeSession
      ? {
          id: activeSession.id,
          openedAt: activeSession.openedAt.toISOString(),
          orders: activeSession.orders.map(toOrderDto),
          billPrintedAt: activeSession.billPrintedAt ? activeSession.billPrintedAt.toISOString() : null,
          billPrintedByName: activeSession.billPrintedBy?.name ?? null,
          billReprintCount: activeSession.billReprintCount,
          billPrintFailedAt: activeSession.billPrintFailedAt ? activeSession.billPrintFailedAt.toISOString() : null,
          billPrintFailReason: activeSession.billPrintFailReason,
        }
      : null,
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
    paymentMethod: withdrawal.paymentMethod as PaymentMethodCode,
    reason: withdrawal.reason,
    note: withdrawal.note,
    recordedByName: withdrawal.recordedBy.name,
    createdAt: withdrawal.createdAt.toISOString(),
    voidedAt: withdrawal.voidedAt ? withdrawal.voidedAt.toISOString() : null,
    voidedByName: withdrawal.voidedBy?.name ?? null,
    voidReason: withdrawal.voidReason,
  };
}

export function toInventoryItemDto(item: InventoryItem): InventoryItemDto {
  return {
    id: item.id,
    name: item.name,
    unit: item.unit,
    quantityOnHand: item.quantityOnHand.toString(),
    lowStockThreshold: item.lowStockThreshold.toString(),
    isLowStock: Number(item.quantityOnHand) <= Number(item.lowStockThreshold),
    isActive: item.isActive,
    createdAt: item.createdAt.toISOString(),
    updatedAt: item.updatedAt.toISOString(),
  };
}

export function toInventoryTransactionDto(
  tx: InventoryTransaction & { inventoryItem: InventoryItem; user: User }
): InventoryTransactionDto {
  return {
    id: tx.id,
    inventoryItemId: tx.inventoryItemId,
    inventoryItemName: tx.inventoryItem.name,
    type: tx.type as InventoryTxType,
    quantity: tx.quantity.toString(),
    note: tx.note,
    recordedByName: tx.user.name,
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
};

export function toPaymentDto(payment: PaymentWithRelations): PaymentDto {
  return {
    id: payment.id,
    billId: payment.billId,
    methodCode: payment.method.code as PaymentMethodCode,
    channel: payment.channel,
    reference: payment.reference,
    amount: payment.amount.toString(),
    cashierName: payment.cashier.name,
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
};

export function toBillDto(bill: BillWithRelations): BillDto {
  const amountPaid = bill.payments
    .filter((p) => !p.voidedAt)
    .reduce((sum, p) => sum + Number(p.amount), 0);
  const total = Number(bill.total);

  return {
    id: bill.id,
    billNumber: bill.billNumber,
    tableSessionId: bill.tableSessionId,
    tableNumber: bill.tableSession.table.number,
    waiterName: bill.orders[0]?.order.waiter.name ?? null,
    status: bill.status as BillStatus,
    total: bill.total.toString(),
    amountPaid: amountPaid.toString(),
    balance: Math.max(0, total - amountPaid).toString(),
    billPrintedAt: bill.tableSession.billPrintedAt ? bill.tableSession.billPrintedAt.toISOString() : null,
    orders: bill.orders.map((billOrder) => toOrderDto(billOrder.order)),
    payments: bill.payments.map(toPaymentDto),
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
