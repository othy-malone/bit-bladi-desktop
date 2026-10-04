import { z } from "zod";
import { ROLES, STAFF_TITLES } from "@bit-bladi/types";
import { pinSchema } from "./auth.js";

// "WAITRESS" (STAFF_TITLES) is a title on a WAITER, not a role of its own —
// so only a WAITER can carry it. null clears it back to plain "Waiter".
const titleSchema = z.enum(STAFF_TITLES).nullable().optional();

// Format only here. The full PIN policy (weak PINs, 6 digits for owners and
// managers — pin.ts) depends on the account's role, which an update may not
// include, so userService applies it with the role it actually ends up with.
export const createUserSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    pin: pinSchema,
    role: z.enum(ROLES),
    title: titleSchema,
  })
  .refine((data) => !data.title || data.role === "WAITER", {
    message: "Only a waiter can be titled Waitress",
    path: ["title"],
  });

export const updateUserSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    role: z.enum(ROLES).optional(),
    title: titleSchema,
    isActive: z.boolean().optional(),
    pin: pinSchema.optional(),
  })
  .refine((data) => Object.keys(data).length > 0, { message: "No fields to update" });

export type CreateUserInput = z.infer<typeof createUserSchema>;
export type UpdateUserInput = z.infer<typeof updateUserSchema>;
