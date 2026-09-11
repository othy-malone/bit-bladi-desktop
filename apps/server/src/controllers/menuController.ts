import type { Request, Response } from "express";
import * as menuService from "../services/menuService.js";
import * as menuImageService from "../services/menuImageService.js";
import { AppError } from "../lib/AppError.js";
import type {
  CreateCategoryInput,
  CreateMenuItemInput,
  SetMenuItemRecipeInput,
  UpdateMenuItemInput,
} from "@bit-bladi/validation";

function requestContext(req: Request) {
  return { ip: req.ip, userAgent: req.headers["user-agent"] };
}

export async function getMenuHandler(_req: Request, res: Response) {
  const menu = await menuService.getMenu();
  res.json({ data: menu });
}

export async function getMenuAvailabilityHandler(_req: Request, res: Response) {
  res.json({ data: await menuService.getMenuAvailability() });
}

export async function getMenuForManagementHandler(_req: Request, res: Response) {
  const menu = await menuService.getMenuForManagement();
  res.json({ data: menu });
}

export async function createCategoryHandler(req: Request, res: Response) {
  const category = await menuService.createCategory(
    req.body as CreateCategoryInput,
    req.user!.id,
    requestContext(req)
  );
  res.status(201).json({ data: category });
}

export async function createMenuItemHandler(req: Request, res: Response) {
  const item = await menuService.createMenuItem(
    req.body as CreateMenuItemInput,
    req.user!.id,
    requestContext(req)
  );
  res.status(201).json({ data: item });
}

export async function updateMenuItemHandler(req: Request, res: Response) {
  const item = await menuService.updateMenuItem(
    req.params.id!,
    req.body as UpdateMenuItemInput,
    req.user!.id,
    requestContext(req)
  );
  res.json({ data: item });
}

/** Body is raw image bytes (see menu.routes.ts's express.raw() for this one route) — req.body is a Buffer, not a parsed object. */
export async function uploadMenuItemImageHandler(req: Request, res: Response) {
  if (!Buffer.isBuffer(req.body)) {
    throw AppError.badRequest("Expected a raw image body");
  }
  const contentType = req.headers["content-type"];
  if (typeof contentType !== "string") {
    throw AppError.badRequest("Missing Content-Type header");
  }
  const item = await menuImageService.saveMenuItemImage(
    req.params.id!,
    contentType,
    req.body,
    req.user!.id,
    requestContext(req)
  );
  res.json({ data: item });
}

export async function getMenuItemImageHandler(req: Request, res: Response) {
  const image = await menuImageService.getMenuItemImage(req.params.id!);
  if (!image) {
    throw AppError.notFound("No image set for this menu item");
  }
  res.setHeader("Content-Type", image.contentType);
  res.setHeader("Cache-Control", "no-cache"); // a re-upload must never be masked by a stale cached copy
  res.send(image.bytes);
}

export async function deleteMenuItemImageHandler(req: Request, res: Response) {
  const item = await menuImageService.deleteMenuItemImage(req.params.id!, req.user!.id, requestContext(req));
  res.json({ data: item });
}

export async function setMenuItemRecipeHandler(req: Request, res: Response) {
  const item = await menuService.setMenuItemRecipe(
    req.params.id!,
    req.body as SetMenuItemRecipeInput,
    req.user!.id,
    requestContext(req)
  );
  res.json({ data: item });
}

export async function deleteMenuItemHandler(req: Request, res: Response) {
  await menuService.deleteMenuItem(req.params.id!, req.user!.id, requestContext(req));
  res.status(204).send();
}
