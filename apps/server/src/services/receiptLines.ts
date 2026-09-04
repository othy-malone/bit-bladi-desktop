import type { OrderItem } from "@prisma/client";

/** Aggregates identical items (by name+price) across a set of orders into one line per item. */
function aggregateItemLines(
  orders: { items: OrderItem[] }[]
): { name: string; price: string; quantity: number }[] {
  const lineMap = new Map<string, { name: string; price: string; quantity: number }>();

  for (const order of orders) {
    for (const item of order.items) {
      const price = item.priceSnapshot.toString();
      const key = `${item.nameSnapshot}::${price}`;
      const existing = lineMap.get(key);
      if (existing) {
        existing.quantity += item.quantity;
      } else {
        lineMap.set(key, { name: item.nameSnapshot, price, quantity: item.quantity });
      }
    }
  }

  return [...lineMap.values()];
}

/** A receipt aggregates identical items across every order in the bill (§14) — not a per-order breakdown. */
export function aggregateReceiptLines(
  bill: { orders: { order: { items: OrderItem[] } }[] }
): { name: string; price: string; quantity: number }[] {
  return aggregateItemLines(bill.orders.map((billOrder) => billOrder.order));
}

type BillOrderForTotals = {
  order: { orderNumber: number; status: string; subtotal: { toString(): string }; discountTotal: { toString(): string } };
};

/**
 * Order numbers, subtotal and discount for a receipt/pre-payment bill,
 * summed the same way recomputeBillTotal does (excluding CANCELLED/VOIDED
 * orders) so the printed total, subtotal and discount always agree.
 */
export function summarizeBillOrders(orders: BillOrderForTotals[]) {
  const live = orders.filter((bo) => bo.order.status !== "CANCELLED" && bo.order.status !== "VOIDED");
  return {
    orderNumbers: live.map((bo) => bo.order.orderNumber),
    subtotal: live.reduce((sum, bo) => sum + Number(bo.order.subtotal), 0).toString(),
    discountTotal: live.reduce((sum, bo) => sum + Number(bo.order.discountTotal), 0).toString(),
  };
}

/** Same aggregation, for the waiter's pre-payment bill which reads straight off a session's orders. */
export function aggregateSessionLines(
  orders: { items: OrderItem[] }[]
): { name: string; price: string; quantity: number }[] {
  return aggregateItemLines(orders);
}
