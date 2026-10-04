import type { User } from "@prisma/client";
import type { PublicUser, Role, StaffTitle } from "@bit-bladi/types";

/** Strips pinHash before a user ever reaches a response body. */
export function toPublicUser(user: User): PublicUser {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role as Role,
    isActive: user.isActive,
    mustChangePin: user.mustChangePin,
    title: (user.staffTitle as StaffTitle | null) ?? null,
  };
}
