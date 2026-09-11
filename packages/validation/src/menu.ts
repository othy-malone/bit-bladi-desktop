import { z } from "zod";

export const createCategorySchema = z.object({
  name: z.string().trim().min(1).max(80),
  sortOrder: z.number().int().optional(),
});

export const createMenuItemSchema = z.object({
  categoryId: z.string().uuid(),
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).optional(),
  price: z.number().positive(),
  imageUrl: z.string().trim().url().optional(),
});

/**
 * A dish's full recipe, replacing whatever it had. An empty array unlinks
 * the dish entirely (it then sells without touching stock). Sent as a whole
 * rather than line-by-line so the manager's screen is always the truth and
 * there's no partial-update state to reconcile.
 */
export const setMenuItemRecipeSchema = z.object({
  ingredients: z
    .array(
      z.object({
        inventoryItemId: z.string().uuid(),
        quantityPerSale: z.number().positive(),
      })
    )
    .max(20)
    .refine(
      (lines) => new Set(lines.map((l) => l.inventoryItemId)).size === lines.length,
      { message: "The same stock item is listed twice — combine them into one line" }
    ),
});

export const updateMenuItemSchema = z
  .object({
    categoryId: z.string().uuid().optional(),
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().trim().max(500).optional(),
    price: z.number().positive().optional(),
    isAvailable: z.boolean().optional(),
    // Nullable (not just optional) so a manager can explicitly clear a
    // photo through the same endpoint — the actual upload sets this via
    // menuImageService directly (a local file, not a pasted URL), this is
    // only ever used to remove one.
    imageUrl: z.string().nullable().optional(),
  })
  .refine((data) => Object.keys(data).length > 0, { message: "No fields to update" });

export type CreateCategoryInput = z.infer<typeof createCategorySchema>;
export type CreateMenuItemInput = z.infer<typeof createMenuItemSchema>;
export type UpdateMenuItemInput = z.infer<typeof updateMenuItemSchema>;
export type SetMenuItemRecipeInput = z.infer<typeof setMenuItemRecipeSchema>;
