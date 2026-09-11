import { prisma } from "../lib/prisma.js";

export const billInclude = {
  tableSession: { include: { table: true } },
  orders: { include: { order: { include: { items: true, waiter: true, kitchenOrder: true } } } },
  payments: { include: { method: true, cashier: true, receipt: true, voidedBy: true, confirmedBy: true } },
  refunds: { include: { requestedBy: true, decidedBy: true, completedBy: true }, orderBy: { createdAt: "asc" } },
} as const;

/** `tableSessionId` is unique, so a session has at most one bill, ever (see billService for why). */
export function findBillForSession(tableSessionId: string) {
  return prisma.bill.findUnique({ where: { tableSessionId }, include: billInclude });
}

export function findBillById(id: string) {
  return prisma.bill.findUnique({ where: { id }, include: billInclude });
}
