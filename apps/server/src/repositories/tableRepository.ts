import { prisma } from "../lib/prisma.js";
import { ONLINE_TABLE_NUMBER } from "@bit-bladi/types";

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

/**
 * The ONLINE pseudo-table is not part of the floor plan: it is an order-type
 * launcher with its own tile and its own list of open orders (§ Online
 * ordering). Excluding it here is what keeps the floor grid, the cashier's
 * table picker and the owner's table management screen showing exactly the
 * tables they always showed.
 */
const DINE_IN_ONLY = { kind: "DINE_IN" } as const;

/** The staff floor grid (waiter/cashier/manager taking orders/settling bills) — a removed table is hidden here. */
export function findAllTables() {
  return prisma.restaurantTable.findMany({
    where: { isActive: true, ...DINE_IN_ONLY },
    include: tableInclude,
    orderBy: { number: "asc" },
  });
}

/**
 * The owner's table management screen ("All tables"). Removed tables are
 * gone for good (tableService.updateTable), so they aren't listed here either.
 */
export function findAllTablesForManagement() {
  return prisma.restaurantTable.findMany({ where: { isActive: true, ...DINE_IN_ONLY }, include: tableInclude, orderBy: { number: "asc" } });
}

/**
 * The ONLINE pseudo-table, created on demand. Upserted rather than merely
 * read so a database built with `prisma db push` (the test suite) behaves
 * exactly like one built from migrations, which insert this row — see
 * bootstrap/onlineOrders.ts.
 */
export function findOrCreateOnlineTable() {
  return prisma.restaurantTable.upsert({
    where: { number: ONLINE_TABLE_NUMBER },
    update: {},
    create: { number: ONLINE_TABLE_NUMBER, capacity: 0, kind: "ONLINE" },
  });
}

/**
 * Every open online order, newest last. Unlike a real table — which has at
 * most one open session — the ONLINE pseudo-table deliberately holds many at
 * once, one per order, so two simultaneous online orders are two separate
 * orders and two separate bills.
 */
export function findOpenOnlineSessions(tableId: string) {
  return prisma.tableSession.findMany({
    where: { tableId, closedAt: null },
    include: {
      billPrintedBy: true,
      // Payments come along so the list can show where an order's money has
      // arrived so far, without opening the bill (§ Online payment tracking).
      bills: { include: { payments: { include: { method: true } } } },
      orders: {
        include: { items: true, waiter: true, kitchenOrder: true },
        orderBy: { createdAt: "asc" },
      },
    },
    orderBy: { openedAt: "asc" },
  });
}

/** One online order by its session id, with everything the order screen shows. */
export function findOnlineSession(sessionId: string) {
  return prisma.tableSession.findUnique({
    where: { id: sessionId },
    include: {
      table: true,
      billPrintedBy: true,
      orders: {
        include: { items: true, waiter: true, kitchenOrder: true },
        orderBy: { createdAt: "asc" },
      },
    },
  });
}

export function findTableById(id: string) {
  return prisma.restaurantTable.findUnique({ where: { id }, include: tableInclude });
}

export function findTableByNumber(number: string) {
  return prisma.restaurantTable.findUnique({ where: { number } });
}

export function createTable(input: { number: string; capacity: number; notes?: string }) {
  // No `kind` — the owner's table management screen only ever creates real
  // dine-in tables, and the column defaults to DINE_IN.
  return prisma.restaurantTable.create({ data: input, include: tableInclude });
}

export function updateTable(id: string, data: { capacity?: number; notes?: string; isActive?: boolean }) {
  return prisma.restaurantTable.update({ where: { id }, data, include: tableInclude });
}
