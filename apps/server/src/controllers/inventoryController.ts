import type { Request, Response } from "express";
import * as inventoryService from "../services/inventoryService.js";
import type {
  CreateInventoryItemInput,
  MergeInventoryItemInput,
  RecordInventoryTransactionInput,
  UpdateInventoryItemInput,
} from "@bit-bladi/validation";

function requestContext(req: Request) {
  return { ip: req.ip, userAgent: req.headers["user-agent"] };
}

function parseDateQuery(value: unknown): Date | undefined {
  if (typeof value !== "string" || !value) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

export async function listCategoriesHandler(_req: Request, res: Response) {
  res.json({ data: await inventoryService.listCategories() });
}

export async function createCategoryHandler(req: Request, res: Response) {
  const { name } = req.body as { name: string };
  const category = await inventoryService.createCategory(name, req.user!, requestContext(req));
  res.status(201).json({ data: category });
}

export async function listItemsHandler(req: Request, res: Response) {
  const includeInactive = req.query.includeInactive === "true";
  res.json({ data: await inventoryService.listItems(includeInactive) });
}

export async function createItemHandler(req: Request, res: Response) {
  const item = await inventoryService.createItem(req.body as CreateInventoryItemInput, req.user!, requestContext(req));
  res.status(201).json({ data: item });
}

export async function updateItemHandler(req: Request, res: Response) {
  const item = await inventoryService.updateItem(
    req.params.id!,
    req.body as UpdateInventoryItemInput,
    req.user!,
    requestContext(req)
  );
  res.json({ data: item });
}

export async function mergeItemHandler(req: Request, res: Response) {
  const { intoId } = req.body as MergeInventoryItemInput;
  const result = await inventoryService.mergeItems(req.params.id!, intoId, req.user!, requestContext(req));
  res.json({ data: result });
}

export async function deleteItemHandler(req: Request, res: Response) {
  await inventoryService.deleteItem(req.params.id!, req.user!.id, requestContext(req));
  res.status(204).send();
}

export async function listTransactionsHandler(req: Request, res: Response) {
  const data = await inventoryService.listTransactions({
    inventoryItemId: typeof req.query.itemId === "string" ? req.query.itemId : undefined,
    from: parseDateQuery(req.query.from),
    to: parseDateQuery(req.query.to),
  });
  res.json({ data });
}

export async function recordTransactionHandler(req: Request, res: Response) {
  const result = await inventoryService.recordTransaction(
    req.params.id!,
    req.body as RecordInventoryTransactionInput,
    req.user!,
    requestContext(req)
  );
  res.status(201).json({ data: result });
}
