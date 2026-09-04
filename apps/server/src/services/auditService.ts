import { prisma } from "../lib/prisma.js";
import type { AuditLogDto, PaginatedResponse } from "@bit-bladi/types";

export interface RecordAuditLogInput {
  userId?: string | null;
  action: string;
  entityType: string;
  entityId: string;
  oldValue?: unknown;
  newValue?: unknown;
  ip?: string | null;
  userAgent?: string | null;
}

/**
 * Append-only audit trail (§21). This is the only function in the codebase
 * that writes to AuditLog — no controller writes to it directly, and
 * nothing ever updates or deletes a row here.
 */
export function recordAuditLog(input: RecordAuditLogInput) {
  return prisma.auditLog.create({
    data: {
      userId: input.userId ?? null,
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId,
      oldValue: input.oldValue !== undefined ? JSON.stringify(input.oldValue) : null,
      newValue: input.newValue !== undefined ? JSON.stringify(input.newValue) : null,
      ip: input.ip ?? null,
      userAgent: input.userAgent ?? null,
    },
  });
}

const PAGE_SIZE = 50;

/** §21: read-only, paginated by creation order — the only mutation path into this table is recordAuditLog. */
export async function listAuditLogs(cursor?: string): Promise<PaginatedResponse<AuditLogDto>> {
  const rows = await prisma.auditLog.findMany({
    take: PAGE_SIZE + 1,
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    orderBy: { createdAt: "desc" },
    include: { user: true },
  });

  const hasMore = rows.length > PAGE_SIZE;
  const page = hasMore ? rows.slice(0, PAGE_SIZE) : rows;

  return {
    items: page.map((row) => ({
      id: row.id,
      userName: row.user?.name ?? null,
      action: row.action,
      entityType: row.entityType,
      entityId: row.entityId,
      oldValue: row.oldValue,
      newValue: row.newValue,
      createdAt: row.createdAt.toISOString(),
    })),
    nextCursor: hasMore ? page[page.length - 1]!.id : null,
  };
}
