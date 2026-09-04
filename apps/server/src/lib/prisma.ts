import { PrismaClient } from "@prisma/client";

/**
 * Single Prisma client instance for the whole process. Financial
 * operations (payments, business day close) must use
 * `prisma.$transaction(...)` — see services/paymentService.ts (added in
 * the Cashier phase) for the pattern.
 */
export const prisma = new PrismaClient();
