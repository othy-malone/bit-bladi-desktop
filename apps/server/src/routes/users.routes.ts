import { Router } from "express";
import { createUserSchema, updateUserSchema } from "@bit-bladi/validation";
import { ROLE_PERMISSIONS } from "@bit-bladi/types";
import { asyncHandler } from "../lib/asyncHandler.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { validateBody } from "../middleware/validate.js";
import * as userController from "../controllers/userController.js";

const router = Router();
const canManageUsers = requireRole(...ROLE_PERMISSIONS.MANAGE_USERS);

router.get("/", requireAuth, canManageUsers, asyncHandler(userController.listUsersHandler));
router.post(
  "/",
  requireAuth,
  canManageUsers,
  validateBody(createUserSchema),
  asyncHandler(userController.createUserHandler)
);
router.patch(
  "/:id",
  requireAuth,
  canManageUsers,
  validateBody(updateUserSchema),
  asyncHandler(userController.updateUserHandler)
);
router.delete("/:id", requireAuth, canManageUsers, asyncHandler(userController.deleteUserHandler));

export default router;
