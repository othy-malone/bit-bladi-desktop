import type { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { AppError } from "../lib/AppError.js";
import { netPaymentAmount, sumNetPayments } from "../domain/paymentMath.js";
import {
  buildAccountabilityDocument,
  buildBillDocument,
  buildKotDocument,
  buildReceiptDocument,
  type DeliveryDetails,
  type DocumentBranding,
  type DocumentLine,
} from "../printing/documents.js";
import type { PrintDocumentDto } from "@bit-bladi/types";

/**
 * Loads the three printed documents from the POS's real records. Strictly
 * READ-ONLY — previewing or printing a document never creates, changes or
 * numbers anything (a bill's number is reserved by tableService.printBill,
 * not here). The same functions feed the printer and the preview, so the
 * two can't disagree.
 *
 * Money comes from the existing rules: a bill/receipt covers every live
 * (not CANCELLED/VOIDED) order in the table session — the same set
 * billService.recomputeBillTotal charges for — merged into one item list and
 * one total; the KOT covers exactly one sent order.
 */

type OrderForDocument = {
  createdAt: Date;
  status: string;
  subtotal: Prisma.Decimal;
  discountTotal: Prisma.Decimal;
  total: Prisma.Decimal;
  items: { nameSnapshot: string; priceSnapshot: Prisma.Decimal; quantity: number }[];
  waiter: { name: string };
};

const isLive = (order: { status: string }) => order.status !== "CANCELLED" && order.status !== "VOIDED";

/**
 * Delivery details for the printed bill and receipt, and only for an order
 * that actually came from the Online tile (§ 2026-09-22). Gated on the
 * table's kind rather than on the fields being non-null, so a dine-in
 * session can never grow a "Deliver to:" line however its columns were
 * filled in.
 */
function deliveryFor(session: {
  table: { kind: string };
  customerName: string | null;
  customerPhone: string | null;
  deliveryAddress: string | null;
}): DeliveryDetails | null {
  if (session.table.kind !== "ONLINE") return null;
  return {
    customerName: session.customerName,
    customerPhone: session.customerPhone,
    deliveryAddress: session.deliveryAddress,
  };
}

export async function loadBranding(): Promise<DocumentBranding> {
  const settings = await prisma.restaurantSettings.findUnique({ where: { id: "default" } });
  return {
    name: settings?.name.trim() || "Bit Bladi",
    phone: settings?.phone ?? "",
    address: settings?.address ?? "",
    kotShowLogo: settings?.kotShowLogo ?? false,
    priceMode: settings?.receiptPriceMode === "UNIT_PRICE" ? "UNIT_PRICE" : "LINE_TOTAL",
  };
}

/** Live orders only, oldest first. */
function liveOrders<T extends OrderForDocument>(orders: T[]): T[] {
  return orders.filter(isLive).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
}

/** Identical dishes (same name and price) across every order become one line with the combined quantity. */
function mergeLines(orders: OrderForDocument[]): DocumentLine[] {
  const lines = new Map<string, DocumentLine>();
  for (const order of orders) {
    for (const item of order.items) {
      const unitPrice = Number(item.priceSnapshot);
      const key = `${item.nameSnapshot}::${unitPrice}`;
      const existing = lines.get(key);
      if (existing) existing.quantity += item.quantity;
      else lines.set(key, { name: item.nameSnapshot, quantity: item.quantity, unitPrice });
    }
  }
  return [...lines.values()];
}

/** Everyone who served the table, in the order they first sent something. */
function waiterNames(orders: OrderForDocument[]): string[] {
  return [...new Set(orders.map((o) => o.waiter.name))];
}

function sums(orders: OrderForDocument[]) {
  return {
    subtotal: orders.reduce((sum, o) => sum + Number(o.subtotal), 0),
    discountTotal: orders.reduce((sum, o) => sum + Number(o.discountTotal), 0),
    total: orders.reduce((sum, o) => sum + Number(o.total), 0),
  };
}

const orderInclude = { items: true, waiter: true } as const;

/** RECEIPT for one payment: the complete bill, and what this payment brought in. */
export async function getReceiptDocument(receiptId: string): Promise<PrintDocumentDto> {
  const receipt = await prisma.receipt.findUnique({
    where: { id: receiptId },
    include: {
      payment: {
        include: {
          method: true,
          bill: {
            include: {
              tableSession: { include: { table: true } },
              orders: { include: { order: { include: orderInclude } } },
            },
          },
        },
      },
    },
  });
  if (!receipt) {
    throw AppError.notFound("Receipt not found");
  }
  const { payment } = receipt;
  const orders = liveOrders(payment.bill.orders.map((bo) => bo.order));
  const { subtotal, discountTotal } = sums(orders);

  return buildReceiptDocument(
    {
      receiptNumber: receipt.receiptNumber,
      tableNumber: payment.bill.tableSession.table.number,
      waiterNames: waiterNames(orders),
      paidAt: payment.createdAt,
      lines: mergeLines(orders),
      subtotal,
      discountTotal,
      total: Number(payment.bill.total),
      methodLabel: payment.channel ?? payment.method.label,
      reference: payment.reference,
      amountTendered: Number(payment.amount),
      change: Number(payment.change),
      amountPaid: netPaymentAmount(payment),
      delivery: deliveryFor(payment.bill.tableSession),
    },
    await loadBranding()
  );
}

/** BILL for a table session: every live order merged into one bill, with whatever has been paid so far. */
export async function getBillDocumentForSession(sessionId: string): Promise<PrintDocumentDto> {
  const session = await prisma.tableSession.findUnique({
    where: { id: sessionId },
    include: {
      table: true,
      orders: { include: orderInclude },
      bills: {
        include: { payments: { where: { voidedAt: null }, include: { method: true }, orderBy: { createdAt: "asc" } } },
      },
    },
  });
  if (!session) {
    throw AppError.notFound("Table session not found");
  }
  const orders = liveOrders(session.orders);
  if (orders.length === 0) {
    throw AppError.conflict("No orders have been sent for this table yet");
  }
  const bill = session.bills[0] ?? null;
  const payments = bill?.payments ?? [];
  const { subtotal, discountTotal, total } = sums(orders);

  return buildBillDocument(
    {
      billNumber: bill?.billNumber ?? session.billNumber ?? null,
      tableNumber: session.table.number,
      waiterNames: waiterNames(orders),
      at: session.billPrintedAt ?? new Date(),
      lines: mergeLines(orders),
      subtotal,
      discountTotal,
      total,
      payments: payments.map((p) => ({
        methodLabel: p.channel ?? p.method.label,
        reference: p.reference,
        amountTendered: Number(p.amount),
        change: Number(p.change),
      })),
      amountPaid: sumNetPayments(payments),
      delivery: deliveryFor(session),
    },
    await loadBranding()
  );
}

/** BILL for whatever is currently open on a table. */
export async function getBillDocumentForTable(tableId: string): Promise<PrintDocumentDto> {
  const session = await prisma.tableSession.findFirst({ where: { tableId, closedAt: null }, select: { id: true } });
  if (!session) {
    throw AppError.notFound("This table has no open bill");
  }
  return getBillDocumentForSession(session.id);
}

/** KOT for one sent order — exactly the items that order sent to the kitchen. */
/** Readable stage text for the printed form — the enum value is for code, not for a person holding paper. */
const STAGE_LABELS: Record<string, string> = {
  AWAITING_REVIEW: "AWAITING REVIEW",
  AWAITING_RESPONSIBILITY: "AWAITING RESPONSIBILITY",
  AWAITING_SIGNATURE: "AWAITING SIGNATURE",
  AWAITING_APPROVAL: "AWAITING MANAGER APPROVAL",
  POSTED: "POSTED — OUTSTANDING",
  OUTSTANDING: "OUTSTANDING",
  PARTIALLY_RECOVERED: "PARTIALLY RECOVERED",
  RECOVERED: "RECOVERED",
  WRITTEN_OFF: "WRITTEN OFF",
};

/**
 * SHORTAGE / ACCOUNTABILITY FORM for one shortage — the paper a
 * responsible person signs. Read-only like every other document here:
 * printing it changes nothing about the shortage (the print is audited by
 * discrepancyService, which is a record of the act, not of the document).
 *
 * The original trading date comes from the bill's earliest order, not from
 * the shortage row and not from today — the whole point is that it does
 * not move when the form is printed or paid days later.
 */
export async function getAccountabilityDocument(discrepancyId: string): Promise<PrintDocumentDto> {
  const row = await prisma.paymentDiscrepancy.findUnique({
    where: { id: discrepancyId },
    include: {
      bill: {
        include: {
          tableSession: { include: { table: true } },
          orders: { include: { order: { select: { createdAt: true } } } },
        },
      },
      waiter: true,
      cashier: true,
      reviewedBy: true,
      postedBy: true,
      assignments: { include: { user: true }, orderBy: { assignedAt: "asc" } },
      recoveries: true,
      writeOffs: true,
    },
  });
  if (!row) {
    throw AppError.notFound("Shortage not found");
  }

  const difference = Number(row.difference);
  const shortage = difference < 0 ? Math.abs(difference) : 0;
  const assignedTotal = row.assignments.reduce((sum, a) => sum + Number(a.amount), 0);
  const staffRecovered = row.recoveries
    .filter((r) => r.source === "RESPONSIBLE_PERSON")
    .reduce((sum, r) => sum + Number(r.amount), 0);
  const customerRecovered = row.recoveries
    .filter((r) => r.source === "CUSTOMER")
    .reduce((sum, r) => sum + Number(r.amount), 0);
  const writtenOff = row.writeOffs.reduce((sum, w) => sum + Number(w.amount), 0);

  // The trading date the money belongs to: when the food was ordered.
  const orderedAt = row.bill?.orders
    .map((bo) => bo.order.createdAt)
    .sort((a, b) => a.getTime() - b.getTime())[0];

  return buildAccountabilityDocument(
    {
      billNumber: row.bill?.billNumber ?? null,
      tableNumber: row.bill?.tableSession.table.number ?? null,
      originalAt: orderedAt ?? row.bill?.createdAt ?? row.createdAt,
      printedAt: new Date(),
      waiterName: row.waiter?.name ?? null,
      cashierName: row.cashier?.name ?? null,
      expected: Number(row.expectedAmount),
      actual: Number(row.actualAmount),
      shortage,
      reason: row.reason,
      reviewedByName: row.reviewedBy?.name ?? null,
      postedByName: row.postedBy?.name ?? null,
      responsible: row.assignments.map((a) => ({
        name: a.user.name,
        role: a.user.role,
        amount: Number(a.amount),
        signed: a.acknowledgedAt !== null,
      })),
      unassigned: Math.max(0, Math.round((shortage - assignedTotal) * 100) / 100),
      staffRecovered,
      customerRecovered,
      writtenOff,
      outstanding: Math.max(
        0,
        Math.round((shortage - staffRecovered - customerRecovered - writtenOff) * 100) / 100
      ),
      status: STAGE_LABELS[row.stage] ?? row.stage,
    },
    await loadBranding()
  );
}

export async function getKotDocument(kitchenOrderId: string): Promise<PrintDocumentDto> {
  const kitchenOrder = await prisma.kitchenOrder.findUnique({
    where: { id: kitchenOrderId },
    include: { order: { include: { items: true, waiter: true, tableSession: { include: { table: true } } } } },
  });
  if (!kitchenOrder) {
    throw AppError.notFound("Kitchen order not found");
  }
  const { order } = kitchenOrder;
  return buildKotDocument(
    {
      orderNumber: order.orderNumber,
      tableNumber: order.tableSession.table.number,
      waiterName: order.waiter.name,
      createdAt: order.createdAt,
      items: order.items.map((item) => ({ name: item.nameSnapshot, quantity: item.quantity, notes: item.notes })),
      kitchenNote: order.notes,
    },
    await loadBranding()
  );
}
