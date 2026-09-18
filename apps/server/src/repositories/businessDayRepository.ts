import { prisma } from "../lib/prisma.js";

const businessDayInclude = { openedBy: true, closedBy: true } as const;

export function findCurrent() {
  return prisma.businessDay.findFirst({ where: { isClosed: false }, include: businessDayInclude });
}

export function findById(id: string) {
  return prisma.businessDay.findUnique({ where: { id }, include: businessDayInclude });
}

/** Most recently opened day regardless of state — used as the reporting fallback right after a close (§19). */
export function findMostRecent() {
  return prisma.businessDay.findFirst({ orderBy: { openedAt: "desc" }, include: businessDayInclude });
}

export function create(openedById: string, openingCash: number) {
  return prisma.businessDay.create({ data: { openedById, openingCash }, include: businessDayInclude });
}

export async function close(
  id: string,
  closedById: string,
  closedAt: Date,
  totals: {
    cashTotal: number;
    mpesaTotal: number;
    cardTotal: number;
    onlineTotal: number;
    grandTotal: number;
    expectedCash: number;
    actualCashCounted: number | null;
    cashDifference: number | null;
  }
) {
  // Only closes a day that is still open — two managers pressing Close at
  // the same moment can't both close it (the second gets null → "already closed").
  const { count } = await prisma.businessDay.updateMany({
    where: { id, isClosed: false },
    data: { isClosed: true, closedById, closedAt, ...totals },
  });
  return count === 0 ? null : findById(id);
}
