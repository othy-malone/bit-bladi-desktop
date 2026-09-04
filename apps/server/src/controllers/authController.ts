import type { Request, Response } from "express";
import { AppError } from "../lib/AppError.js";
import * as authService from "../services/authService.js";

function requestContext(req: Request) {
  return { ip: req.ip, userAgent: req.headers["user-agent"] };
}

export async function loginHandler(req: Request, res: Response) {
  const { pin } = req.body as { pin: string };
  const result = await authService.loginWithPin(pin, requestContext(req));
  res.json({ data: result });
}

export async function refreshHandler(req: Request, res: Response) {
  const refreshToken = req.body?.refreshToken as string | undefined;
  if (!refreshToken) {
    throw AppError.badRequest("refreshToken is required");
  }
  const result = await authService.refresh(refreshToken);
  res.json({ data: result });
}

export async function logoutHandler(req: Request, res: Response) {
  const refreshToken = req.body?.refreshToken as string | undefined;
  if (refreshToken) {
    await authService.logout(refreshToken, requestContext(req));
  }
  res.status(204).send();
}

export async function meHandler(req: Request, res: Response) {
  const user = await authService.getMe(req.user!.id);
  res.json({ data: user });
}
