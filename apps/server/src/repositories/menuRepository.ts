import { prisma } from "../lib/prisma.js";

/** Public/waiter view — active categories only (items still include unavailable ones so the cart can grey them out). */
export function findMenu() {
  return prisma.category.findMany({
    where: { isActive: true },
    orderBy: { sortOrder: "asc" },
    include: { menuItems: { orderBy: { name: "asc" } } },
  });
}

/** Manager view — everything, including disabled categories/items, so they can be re-enabled. */
export function findMenuForManagement() {
  return prisma.category.findMany({
    orderBy: { sortOrder: "asc" },
    include: { menuItems: { orderBy: { name: "asc" } } },
  });
}

export function createCategory(data: { name: string; sortOrder?: number }) {
  return prisma.category.create({ data });
}

export function createMenuItem(data: {
  categoryId: string;
  name: string;
  description?: string;
  price: number;
  imageUrl?: string;
}) {
  return prisma.menuItem.create({ data });
}

export function updateMenuItem(
  id: string,
  data: Partial<{
    categoryId: string;
    name: string;
    description: string;
    price: number;
    isAvailable: boolean;
    imageUrl: string | null;
  }>
) {
  return prisma.menuItem.update({ where: { id }, data });
}

export function findMenuItemById(id: string) {
  return prisma.menuItem.findUnique({ where: { id } });
}

/** OrderItem.menuItemId has no onDelete: SetNull — a real hard delete while order history exists would just throw a raw FK error, so the service checks this first and turns it into a clear conflict instead. */
export function countOrderItemsForMenuItem(id: string) {
  return prisma.orderItem.count({ where: { menuItemId: id } });
}

/** Only ever reachable once the order-history check above has passed — MenuItemModifier rows carry no history of their own (OrderItemModifier already snapshots name/price), safe to drop alongside the item itself. */
export function deleteMenuItem(id: string) {
  return prisma.$transaction([
    prisma.menuItemModifier.deleteMany({ where: { menuItemId: id } }),
    prisma.menuItem.delete({ where: { id } }),
  ]);
}
