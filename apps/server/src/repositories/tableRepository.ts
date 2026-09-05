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

/** The staff floor grid (waiter/cashier/manager taking orders/settling bills) — a removed table is hidden here. */
export function findAllTables() {
  return prisma.restaurantTable.findMany({
    where: { isActive: true },
    include: tableInclude,
    orderBy: { number: "asc" },
  });
}

/** The owner's table management screen — includes removed tables too, so they can be restored. */
export function findAllTablesForManagement() {
  return prisma.restaurantTable.findMany({ include: tableInclude, orderBy: { number: "asc" } });
}

export function findTableById(id: string) {
  return prisma.restaurantTable.findUnique({ where: { id }, include: tableInclude });
}

export function findTableByNumber(number: string) {
  return prisma.restaurantTable.findUnique({ where: { number } });
}

export function createTable(input: { number: string; capacity: number; notes?: string }) {
  return prisma.restaurantTable.create({ data: input, include: tableInclude });
}

export function updateTable(id: string, data: { capacity?: number; notes?: string; isActive?: boolean }) {
  return prisma.restaurantTable.update({ where: { id }, data, include: tableInclude });
}
