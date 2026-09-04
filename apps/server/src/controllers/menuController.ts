import type { Request, Response } from "express";
import * as menuService from "../services/menuService.js";
import type { CreateCategoryInput, CreateMenuItemInput, UpdateMenuItemInput } from "@bit-bladi/validation";

function requestContext(req: Request) {
  return { ip: req.ip, userAgent: req.headers["user-agent"] };
}

export async function getMenuHandler(_req: Request, res: Response) {
  const menu = await menuService.getMenu();
  res.json({ data: menu });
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
