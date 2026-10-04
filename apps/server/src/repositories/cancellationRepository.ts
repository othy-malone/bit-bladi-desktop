import { prisma } from "../lib/prisma.js";

const cancellationInclude = {
  order: { include: { tableSession: { include: { table: true } }, waiter: true } },
  requestedBy: true,
  decidedBy: true,
} as const;

export function findPendingForOrder(orderId: string) {
  return prisma.cancellationRequest.findFirst({ where: { orderId, status: "PENDING" } });
}

export function findPendingRequests() {
  return prisma.cancellationRequest.findMany({
    where: { status: "PENDING" },
    orderBy: { createdAt: "asc" },
    include: cancellationInclude,
  });
}

export function findCancellationById(id: string) {
  return prisma.cancellationRequest.findUnique({ where: { id }, include: cancellationInclude });
}

export function decideCancellation(id: string, status: "APPROVED" | "REJECTED", approvedById: string) {
  return prisma.cancellationRequest.update({
    where: { id },
    data: { status, approvedById, decidedAt: new Date() },
    include: cancellationInclude,
  });
}

/** Every cancellation request, or only those requested within [from, to) when given. */
export function findAllCancellations(window?: { from: Date; to: Date }) {
  return prisma.cancellationRequest.findMany({
    where: window ? { createdAt: { gte: window.from, lt: window.to } } : undefined,
    orderBy: { createdAt: "desc" },
    include: cancellationInclude,
  });
}
