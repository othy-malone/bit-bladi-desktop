import type { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { isSqlite } from "../lib/env.js";
import { withSerializableRetry } from "../lib/serializableRetry.js";
import { AppError } from "../lib/AppError.js";
import { recordAuditLog } from "./auditService.js";
import { applySaleDeduction, assertStockForOrder, notifyStockChanged } from "./inventoryService.js";
import { emitBroadcast, emitToRoles } from "../websocket/realtime.js";
import { toKitchenOrderDto, toOrderDto, toTableDto } from "./mappers.js";
import { ONLINE_TABLE_NUMBER, type OrderType } from "@bit-bladi/types";
import { updatePrintStatus } from "../repositories/kitchenOrderRepository.js";
import { getKotDocument } from "./documentService.js";
import { printKitchenTicket } from "../printing/PrinterService.js";
import { calculateSubtotal } from "../domain/orderMath.js";
import type { CreateOrderInput } from "@bit-bladi/validation";
import type { RequestContext } from "./authService.js";

async function nextCounterValue(tx: Prisma.TransactionClient, key: string): Promise<number> {
  const counter = await tx.counter.update({ where: { key }, data: { value: { increment: 1 } } });
  return counter.value;
}

const ORDER_FOR_DTO_INCLUDE = { items: true, waiter: true, kitchenOrder: true } as const;

/**
 * The table plus exactly the one session this request is about.
 *
 * A dine-in table has at most one open session, so scoping by session id is
 * the same set it always was. The ONLINE pseudo-table holds many open
 * sessions at once (one per online order) — there, filtering to "all open
 * sessions" and taking the first, as this used to, would hand the caller
 * somebody else's order. Passing the session id makes the answer exact for
 * both.
 */
function tableWithSessionInclude(sessionId: string) {
  return {
    sessions: {
      where: { id: sessionId },
      include: {
        billPrintedBy: true,
        orders: {
          include: { items: true, waiter: true, kitchenOrder: true },
          orderBy: { createdAt: "asc" as const },
        },
      },
    },
  } as const;
}

/**
 * Finds — or opens — the session this order belongs to, and the table it
 * hangs off. See createAndSendOrder's doc comment for the three ways a
 * request names its target.
 *
 * Runs inside the caller's transaction on purpose: opening an online order's
 * session and creating its first order have to be one atomic act, exactly as
 * opening a dine-in table's session and its first order always were.
 */
async function resolveTarget(
  tx: Prisma.TransactionClient,
  input: CreateOrderInput,
  waiterId: string
) {
  if (input.tableSessionId) {
    const session = await tx.tableSession.findUnique({
      where: { id: input.tableSessionId },
      include: { table: true },
    });
    if (!session) {
      throw AppError.notFound("Online order not found");
    }
    if (session.closedAt !== null) {
      throw AppError.conflict("This online order has already been settled and closed");
    }
    return { table: session.table, session };
  }

  if (input.orderType === "ONLINE") {
    // Upsert rather than a plain read so a database built with `prisma db
    // push` behaves like one built from migrations, which insert this row —
    // same reasoning as bootstrap/onlineOrders.ts.
    const table = await tx.restaurantTable.upsert({
      where: { number: ONLINE_TABLE_NUMBER },
      update: {},
      create: { number: ONLINE_TABLE_NUMBER, capacity: 0, kind: "ONLINE" },
    });
    // Always a NEW session: one session per online order, never a shared one.
    const session = await tx.tableSession.create({
      data: {
        tableId: table.id,
        openedById: waiterId,
        customerName: input.onlineDetails?.customerName,
        customerPhone: input.onlineDetails?.customerPhone,
        deliveryAddress: input.onlineDetails?.deliveryAddress,
        riderInfo: input.onlineDetails?.riderInfo,
        deliveryNotes: input.onlineDetails?.deliveryNotes,
      },
    });
    return { table, session };
  }

  const table = await tx.restaurantTable.findUnique({ where: { id: input.tableId! } });
  if (!table) {
    throw AppError.notFound("Table not found");
  }
  // The pseudo-table is reachable by id, but ordering "at" it as though it
  // were a table would open a shared session that every online order then
  // piled onto — the one thing this feature exists to prevent.
  if (table.kind !== "DINE_IN") {
    throw AppError.badRequest(
      `${table.number} orders need orderType or an existing tableSessionId, not tableId`
    );
  }

  let session = await tx.tableSession.findFirst({ where: { tableId: table.id, closedAt: null } });
  session ??= await tx.tableSession.create({ data: { tableId: table.id, openedById: waiterId } });
  return { table, session };
}

/**
 * Builds the cart into a real order and immediately sends it to the
 * kitchen — the waiter UI has no separate "save draft" step (the cart is
 * client-side state until "Send Order" is pressed), so this does both in
 * one atomic transaction: open/reuse the table session, snapshot prices,
 * create the Order + KitchenOrder, and flip the table to OCCUPIED (§7-9,
 * §15). Audit logging and realtime events happen after commit so they
 * never run on a second connection while the transaction still holds the
 * write lock.
 *
 * Serializable on Postgres (no-op on SQLite, which already serializes all
 * writes globally) for the same reason shiftService/businessDayService use
 * it: two waiters tapping "Send Order" for the same available table at the
 * same instant must never both see it as available and each create their
 * own TableSession — one has to lose the race cleanly, not silently split
 * one table into two concurrent sessions (§22 audit finding, 2026-09-08 —
 * this was a real gap: every *other* "two people race for the same row"
 * flow already had this, this one didn't).
 *
 * `idempotencyKey` mirrors paymentService.recordPayment's pattern: a
 * double-click on "Send Order", a browser retry on a flaky connection, or
 * the client replaying the same request must never create a second order
 * — replaying the same key returns the original order/table state instead
 * of charging the kitchen with a duplicate ticket (§ Order idempotency
 * gap-rectification pass, 2026-09-07).
 *
 * The request names its target exactly one of three ways (§ Online ordering,
 * 2026-09-18 — see createOrderSchema, which enforces the "exactly one" part):
 *
 *   tableId        a dine-in table: reuse its one open session or open it.
 *                  Unchanged from before this feature existed.
 *   orderType      ONLINE: ALWAYS open a brand-new session, with its own
 *                  order number and its own bill. Never reuse an open one —
 *                  that is precisely what stops two simultaneous online
 *                  orders merging onto one bill.
 *   tableSessionId an existing online order: add another round to it, the
 *                  way a second round on a dine-in table reuses its session.
 *
 * A takeaway is none of these: it is a dine-in-style sale of "Take Away"
 * menu items, so it arrives here as an ordinary tableId order.
 */
export async function createAndSendOrder(
  input: CreateOrderInput,
  waiterId: string,
  ctx: RequestContext
) {
  const committed = await withSerializableRetry(() => prisma.$transaction(async (tx) => {
    if (input.idempotencyKey) {
      const existing = await tx.order.findUnique({
        where: { idempotencyKey: input.idempotencyKey },
        include: { ...ORDER_FOR_DTO_INCLUDE, tableSession: { include: { table: true } } },
      });
      if (existing) {
        const fullTable = await tx.restaurantTable.findUniqueOrThrow({
          where: { id: existing.tableSession.table.id },
          include: tableWithSessionInclude(existing.tableSessionId),
        });
        return {
          order: existing,
          kitchenOrder: existing.kitchenOrder,
          table: fullTable,
          tableSessionId: existing.tableSessionId,
          kind: existing.tableSession.table.kind as OrderType,
          tableWasAvailable: false,
          replayed: true as const,
        };
      }
    }

    const businessDay = await tx.businessDay.findFirst({ where: { isClosed: false } });
    if (!businessDay) {
      throw AppError.conflict("No business day is open — ask a manager to open one before taking orders");
    }

    const resolved = await resolveTarget(tx, input, waiterId);
    const table = resolved.table;
    const session = resolved.session;

    // The bill lock (§ product decision 2026-09-08): once the waiter's
    // pre-payment bill has been printed for this table's session
    // (session.billPrintedAt, set by tableService.printBill), the order is
    // locked — no new round of items can be sent, regardless of role.
    // KOT printing never sets this field, so it deliberately does NOT lock
    // anything (kotPrintedAt lives on KitchenOrder, a completely separate
    // field this check never looks at) — only the bill does. A brand-new
    // session (just created above) always has billPrintedAt: null, so a
    // fresh table is never affected by this check.
    if (session.billPrintedAt !== null) {
      throw new AppError(409, "BILL_ALREADY_PRINTED", "Cannot modify order because the bill has already been printed.");
    }

    const menuItems = await tx.menuItem.findMany({
      where: { id: { in: input.items.map((i) => i.menuItemId) } },
    });
    const menuItemById = new Map(menuItems.map((m) => [m.id, m]));

    for (const item of input.items) {
      const menuItem = menuItemById.get(item.menuItemId);
      if (!menuItem) {
        throw AppError.badRequest(`Menu item ${item.menuItemId} does not exist`);
      }
      if (!menuItem.isAvailable) {
        throw AppError.badRequest(`${menuItem.name} is currently unavailable`);
      }
    }

    // The authoritative stock check — before the Order, its KOT, or any
    // stock movement exists, so a refused order leaves nothing behind (no
    // partial sale, no KOT, no deduction). The waiter screen checks too, but
    // only this is trusted: it also catches a manipulated request, and a
    // second waiter racing for the last unit.
    await assertStockForOrder(tx, input.items, new Map(menuItems.map((m) => [m.id, m.name])));

    const subtotal = calculateSubtotal(
      input.items.map((item) => ({
        price: Number(menuItemById.get(item.menuItemId)!.price),
        quantity: item.quantity,
      }))
    );

    const orderNumber = await nextCounterValue(tx, "order_number");

    const order = await tx.order.create({
      data: {
        orderNumber,
        tableSessionId: session.id,
        waiterId,
        status: "SUBMITTED",
        subtotal,
        total: subtotal,
        businessDayId: businessDay.id,
        notes: input.notes,
        idempotencyKey: input.idempotencyKey,
        items: {
          create: input.items.map((item) => {
            const menuItem = menuItemById.get(item.menuItemId)!;
            return {
              menuItemId: menuItem.id,
              nameSnapshot: menuItem.name,
              priceSnapshot: menuItem.price,
              quantity: item.quantity,
              notes: item.notes,
            };
          }),
        },
      },
      include: { items: true, waiter: true },
    });

    const kitchenOrder = await tx.kitchenOrder.create({
      data: {
        orderId: order.id,
        status: "NEW",
        items: {
          create: order.items.map((item) => ({
            name: item.nameSnapshot,
            quantity: item.quantity,
            notes: item.notes,
          })),
        },
      },
      include: { items: true },
    });

    // Stock leaves the shelf the moment the kitchen is told to cook, not
    // when the customer pays — so the deduction belongs here, inside the
    // same transaction as the order and the KOT (§ stock deduction plan).
    // It sits after the idempotency replay branch above, which returns
    // early, so a double-tapped "Send Order" can never deduct twice.
    // Dishes with no linked stock item write nothing at all.
    const movedInventoryItemIds = await applySaleDeduction(tx, order, waiterId);

    // Only a real table has a floor status to flip. The ONLINE pseudo-table
    // is an order-type launcher, not a place anyone sits: it must never read
    // as OCCUPIED, or the floor grid, the cashier's table picker and the
    // dashboard's "tables occupied" figure would all start counting delivery
    // traffic as a busy dining room.
    const isDineIn = table.kind === "DINE_IN";
    const tableWasAvailable = isDineIn && table.status === "AVAILABLE";
    if (tableWasAvailable) {
      await tx.restaurantTable.update({ where: { id: table.id }, data: { status: "OCCUPIED" } });
    }

    const fullTable = await tx.restaurantTable.findUniqueOrThrow({
      where: { id: table.id },
      include: tableWithSessionInclude(session.id),
    });

    return {
      order,
      kitchenOrder,
      table: fullTable,
      tableSessionId: session.id,
      kind: table.kind as OrderType,
      tableWasAvailable,
      movedInventoryItemIds,
      replayed: false as const,
    };
  }, isSqlite ? undefined : { isolationLevel: "Serializable" }));

  if (committed.replayed) {
    // Same request, same key — the original order/KOT/table state already
    // exists and was already printed, audit-logged, and broadcast the first
    // time. Returning it again (instead of re-doing any of that) is exactly
    // what makes this safe to retry.
    return {
      order: toOrderDto(committed.order),
      table: toTableDto(committed.table),
      tableSessionId: committed.tableSessionId,
      kind: committed.kind,
    };
  }

  await recordAuditLog({
    userId: waiterId,
    action: "ORDER_SUBMITTED",
    entityType: "Order",
    entityId: committed.order.id,
    newValue: { orderNumber: committed.order.orderNumber, total: committed.order.total.toString() },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });
  await recordAuditLog({
    userId: waiterId,
    action: "KOT_CREATED",
    entityType: "KitchenOrder",
    entityId: committed.kitchenOrder.id,
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  const tableDto = toTableDto(committed.table);

  // Printing happens after commit and never blocks/rolls back the order
  // (§9, §33) — the kitchen has no screen to see this (§7); the waiter's
  // table view shows the final print status and can Retry Print if it failed.
  const printResult = await printKitchenTicket(await getKotDocument(committed.kitchenOrder.id));
  const printedKitchenOrder = await updatePrintStatus(
    committed.kitchenOrder.id,
    printResult.success
      ? { printedAt: new Date() }
      : { printFailedAt: new Date(), printFailReason: printResult.reason ?? "Unknown printer error" }
  );
  await recordAuditLog({
    userId: waiterId,
    action: printResult.success ? "KOT_PRINTED" : "KOT_PRINT_FAILED",
    entityType: "KitchenOrder",
    entityId: committed.kitchenOrder.id,
    newValue: printResult.success ? undefined : { reason: printResult.reason },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });
  const kitchenOrderDto = toKitchenOrderDto(printedKitchenOrder);
  const orderDto = toOrderDto({ ...committed.order, kitchenOrder: printedKitchenOrder });

  emitToRoles(["MANAGER", "OWNER"], "kot.created", kitchenOrderDto);
  emitBroadcast("order.created", orderDto);
  if (committed.tableWasAvailable) {
    emitBroadcast("table.updated", tableDto);
  }
  // Only if something actually moved — a menu of unlinked dishes stays
  // silent. Managers' Stock page and every waiter's menu (OUT OF STOCK)
  // both refresh from this.
  if (committed.movedInventoryItemIds.length > 0) {
    notifyStockChanged(committed.movedInventoryItemIds);
  }

  return {
    order: orderDto,
    table: tableDto,
    tableSessionId: committed.tableSessionId,
    kind: committed.kind,
  };
}

export async function getOrder(id: string) {
  const order = await prisma.order.findUnique({
    where: { id },
    include: { items: true, waiter: true, kitchenOrder: true },
  });
  if (!order) {
    throw AppError.notFound("Order not found");
  }
  return toOrderDto(order);
}

/**
 * The cashier-facing "search by order number" lookup (§ payment workflow):
 * a waiter tells the customer/cashier an order number, and the cashier finds
 * the table/bill from that alone — they don't need to know which table it
 * was, or click through the tables grid.
 */
export async function findOrderByNumber(orderNumber: number) {
  const order = await prisma.order.findUnique({
    where: { orderNumber },
    include: {
      items: true,
      waiter: true,
      kitchenOrder: true,
      tableSession: { include: { table: true } },
    },
  });
  if (!order) {
    throw AppError.notFound(`No order #${orderNumber} found`);
  }
  return {
    order: toOrderDto(order),
    tableId: order.tableSession.table.id,
    tableNumber: order.tableSession.table.number,
    // The exact session, not just the table. The ONLINE pseudo-table holds
    // many open sessions at once, so the table id alone can no longer say
    // which bill the cashier just searched for — this is what lets them open
    // that one online order and nobody else's.
    tableSessionId: order.tableSessionId,
    kind: order.tableSession.table.kind as OrderType,
  };
}
