import type { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { AppError } from "../lib/AppError.js";
import { recordAuditLog } from "./auditService.js";
import { emitBroadcast, emitToRoles } from "../websocket/realtime.js";
import { toKitchenOrderDto, toOrderDto, toTableDto } from "./mappers.js";
import { findKitchenOrderById, updatePrintStatus } from "../repositories/kitchenOrderRepository.js";
import { printKitchenTicket } from "../printing/PrinterService.js";
import { calculateSubtotal } from "../domain/orderMath.js";
import type { CreateOrderInput } from "@bit-bladi/validation";
import type { RequestContext } from "./authService.js";

async function nextCounterValue(tx: Prisma.TransactionClient, key: string): Promise<number> {
  const counter = await tx.counter.update({ where: { key }, data: { value: { increment: 1 } } });
  return counter.value;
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
 */
export async function createAndSendOrder(
  input: CreateOrderInput,
  waiterId: string,
  ctx: RequestContext
) {
  const committed = await prisma.$transaction(async (tx) => {
    const table = await tx.restaurantTable.findUnique({ where: { id: input.tableId } });
    if (!table) {
      throw AppError.notFound("Table not found");
    }

    const businessDay = await tx.businessDay.findFirst({ where: { isClosed: false } });
    if (!businessDay) {
      throw AppError.conflict("No business day is open — ask a manager to open one before taking orders");
    }

    let session = await tx.tableSession.findFirst({ where: { tableId: table.id, closedAt: null } });
    session ??= await tx.tableSession.create({ data: { tableId: table.id, openedById: waiterId } });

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

    let updatedTable = table;
    if (table.status === "AVAILABLE") {
      updatedTable = await tx.restaurantTable.update({
        where: { id: table.id },
        data: { status: "OCCUPIED" },
      });
    }

    const fullTable = await tx.restaurantTable.findUniqueOrThrow({
      where: { id: updatedTable.id },
      include: {
        sessions: {
          where: { closedAt: null },
          include: {
            billPrintedBy: true,
            orders: {
              include: { items: true, waiter: true, kitchenOrder: true },
              orderBy: { createdAt: "asc" },
            },
          },
        },
      },
    });

    return { order, kitchenOrder, table: fullTable, tableWasAvailable: table.status === "AVAILABLE" };
  });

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
  const kitchenOrderFull = await findKitchenOrderById(committed.kitchenOrder.id);
  const printResult = await printKitchenTicket({
    orderNumber: kitchenOrderFull!.order.orderNumber,
    tableNumber: kitchenOrderFull!.order.tableSession.table.number,
    waiterName: kitchenOrderFull!.order.waiter.name,
    items: kitchenOrderFull!.order.items.map((item) => ({
      name: item.nameSnapshot,
      quantity: item.quantity,
      price: item.priceSnapshot.toString(),
      notes: item.notes,
    })),
  });
  const printedKitchenOrder = await updatePrintStatus(
    committed.kitchenOrder.id,
    printResult.success ? { printedAt: new Date() } : { printFailedAt: new Date() }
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

  return { order: orderDto, table: tableDto };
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
  };
}
