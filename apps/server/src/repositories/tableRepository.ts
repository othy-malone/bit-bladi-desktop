import { prisma } from "../lib/prisma.js";

/** Only the currently-open session (if any) and its orders — a table has at most one active session. */
const tableInclude = {
  sessions: {
    where: { closedAt: null },
    include: {
      billPrintedBy: true,
      orders: {
        include: { items: true, waiter: true, kitchenOrder: true },
        orderBy: { createdAt: "asc" as const },
      },
    },
  },
};

export function findAllTables() {
  return prisma.restaurantTable.findMany({ include: tableInclude, orderBy: { number: "asc" } });
}

export function findTableById(id: string) {
  return prisma.restaurantTable.findUnique({ where: { id }, include: tableInclude });
}
