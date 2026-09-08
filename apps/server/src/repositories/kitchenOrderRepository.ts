import { prisma } from "../lib/prisma.js";

const kitchenOrderInclude = {
  items: true,
  order: { include: { items: true, waiter: true, tableSession: { include: { table: true } } } },
};

export function findKitchenOrderById(id: string) {
  return prisma.kitchenOrder.findUnique({ where: { id }, include: kitchenOrderInclude });
}

export function updatePrintStatus(
  id: string,
  data: { printedAt?: Date | null; printFailedAt?: Date | null; printFailReason?: string | null }
) {
  return prisma.kitchenOrder.update({ where: { id }, data, include: kitchenOrderInclude });
}
