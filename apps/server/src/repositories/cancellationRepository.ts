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

export function findAllCancellations() {
  return prisma.cancellationRequest.findMany({
    orderBy: { createdAt: "desc" },
    include: cancellationInclude,
  });
}
