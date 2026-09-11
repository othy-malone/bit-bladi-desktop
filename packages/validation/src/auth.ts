import { z } from "zod";
import { PIN_MAX_LENGTH, PIN_MIN_LENGTH } from "./pin.js";

/**
 * 4 to 6 digits (owners and managers must use 6 — see pin.ts). Signing in
 * only checks the format: whether a PIN is too easy to guess is judged when
 * it is set (userService / authService.changePin), and a weak PIN that
 * already exists forces a change at the next sign-in (authService.loginWithPin).
 */
export const pinSchema = z
  .string()
  .regex(
    new RegExp(`^\\d{${PIN_MIN_LENGTH},${PIN_MAX_LENGTH}}$`),
    `PIN must be ${PIN_MIN_LENGTH} to ${PIN_MAX_LENGTH} digits`
  );

export const loginSchema = z.object({
  pin: pinSchema,
});

/** Changing your own PIN: the current one proves it's really you at the terminal. */
export const changePinSchema = z.object({
  currentPin: pinSchema,
  newPin: pinSchema,
});

/**
 * First launch of a fresh install: the Owner creates their own account and
 * chooses its PIN on screen — nothing is generated, logged or written to a file.
 */
export const setupOwnerSchema = z.object({
  name: z.string().trim().min(1).max(120),
  pin: pinSchema,
});

export type LoginInput = z.infer<typeof loginSchema>;
export type ChangePinInput = z.infer<typeof changePinSchema>;
export type SetupOwnerInput = z.infer<typeof setupOwnerSchema>;
