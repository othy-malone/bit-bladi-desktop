import { prisma } from "../lib/prisma.js";

export function findUserById(id: string) {
  return prisma.user.findUnique({ where: { id } });
}

/** Manager → Users. Permanently deleted accounts (deletedAt) are never listed. */
export function findAllUsers() {
  return prisma.user.findMany({ where: { deletedAt: null }, orderBy: { name: "asc" } });
}

/** Only active staff can sign in or hold a PIN — used for both PIN login and PIN-uniqueness checks. */
export function findAllActiveUsers() {
  return prisma.user.findMany({ where: { isActive: true } });
}

export function createUser(data: { name: string; email: string; pinHash: string; role: string }) {
  return prisma.user.create({ data });
}

export function updateUser(
  id: string,
  data: Partial<{ name: string; role: string; isActive: boolean; pinHash: string }>
) {
  return prisma.user.update({ where: { id }, data });
}
