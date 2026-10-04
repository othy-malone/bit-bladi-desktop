import type { Request, Response } from "express";
import * as userService from "../services/userService.js";
import type { CreateUserInput, UpdateUserInput } from "@bit-bladi/validation";

function requestContext(req: Request) {
  return { ip: req.ip, userAgent: req.headers["user-agent"] };
}

export async function listUsersHandler(_req: Request, res: Response) {
  const users = await userService.listUsers();
  res.json({ data: users });
}

export async function createUserHandler(req: Request, res: Response) {
  const user = await userService.createUser(req.body as CreateUserInput, req.user!, requestContext(req));
  res.status(201).json({ data: user });
}

export async function updateUserHandler(req: Request, res: Response) {
  const user = await userService.updateUser(
    req.params.id!,
    req.body as UpdateUserInput,
    req.user!,
    requestContext(req)
  );
  res.json({ data: user });
}

export async function deleteUserHandler(req: Request, res: Response) {
  await userService.deleteUser(req.params.id!, req.user!, requestContext(req));
  res.status(204).end();
}
