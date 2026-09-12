import { z } from "zod";
import { INVENTORY_TX_TYPES } from "@bit-bladi/types";

export const createInventoryCategorySchema = z.object({
  name: z.string().trim().min(1).max(60),
});

export const createInventoryItemSchema = z.object({
  name: z.string().trim().min(1).max(80),
  unit: z.string().trim().min(1).max(20),
  categoryId: z.string().uuid(),
  lowStockThreshold: z.number().min(0).default(0),
});

export const updateInventoryItemSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  unit: z.string().trim().min(1).max(20).optional(),
  categoryId: z.string().uuid().optional(),
  lowStockThreshold: z.number().min(0).optional(),
  isActive: z.boolean().optional(),
});

/**
 * Folding a duplicate stock item into the one being kept ("Rice" and
 * "rice", "Eggplant Salat" and "Eggplant salat"). Only the survivor's id
 * is in the body — the duplicate is the :id in the path, which is the way
 * round that makes the destructive half explicit in the URL.
 */
export const mergeInventoryItemSchema = z.object({
  intoId: z.string().uuid(),
});

export const recordInventoryTransactionSchema = z.object({
  type: z.enum(INVENTORY_TX_TYPES),
  // Always a positive magnitude — STOCK_OUT/WASTAGE subtract it, STOCK_IN
  // adds it, ADJUSTMENT's sign is chosen by which of those two the caller
  // means (the service maps ADJUSTMENT to a signed delta separately since
  // a count correction can go either direction) — never a client-supplied
  // negative number, which would make "type" and "sign" fight each other.
  quantity: z.number().positive(),
  note: z.string().trim().max(300).optional(),
  // Only meaningful for type "ADJUSTMENT" — whether the counted stock is
  // higher or lower than what the system currently shows. Ignored for the
  // other three types, which have a fixed direction by definition.
  direction: z.enum(["INCREASE", "DECREASE"]).optional(),
});

export type CreateInventoryCategoryInput = z.infer<typeof createInventoryCategorySchema>;
export type CreateInventoryItemInput = z.infer<typeof createInventoryItemSchema>;
export type UpdateInventoryItemInput = z.infer<typeof updateInventoryItemSchema>;
export type MergeInventoryItemInput = z.infer<typeof mergeInventoryItemSchema>;
export type RecordInventoryTransactionInput = z.infer<typeof recordInventoryTransactionSchema>;
