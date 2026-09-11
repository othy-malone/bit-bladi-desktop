import type { Role } from "@bit-bladi/types";

/**
 * Staff PIN rules (production hardening C2, 2026-09-11). One source of truth
 * for the server — which enforces it on every PIN anyone sets — and the POS
 * screens, which check it before the request is even sent.
 *
 * A PIN is the only thing a person types to sign in, so a guessable one is a
 * guessable account. These rules block the PINs people actually pick.
 */
export const PIN_MIN_LENGTH = 4;
export const PIN_MAX_LENGTH = 6;

/**
 * Owners and managers can void payments, approve refunds, withdraw cash and
 * manage staff, so their PIN must be 6 digits (1,000,000 combinations rather
 * than 10,000).
 */
export const PRIVILEGED_PIN_LENGTH = 6;
export const PRIVILEGED_ROLES: readonly Role[] = ["OWNER", "MANAGER"];

export function isPrivilegedRole(role: Role): boolean {
  return PRIVILEGED_ROLES.includes(role);
}

// Well-known PINs that the pattern rules below don't catch: keypad lines and
// shapes, runs that skip a digit, famous numbers.
const COMMON_PINS = new Set([
  "1357", "2468", "1379", "7913", "1397", "2580", "0852", "1470", "0741", "3690", "0963",
  "1590", "9510", "7531", "8642", "1793", "3971",
  "147258", "258369", "369258", "852741", "963852", "159753", "951357", "147369",
  "789456", "456123", "123654", "102030", "112358", "314159", "271828", "135790", "246801",
]);

/** 1234, 4567, 7890, 9876, 3210 … (each digit one more, or one less, than the last). */
function isStraightRun(pin: string): boolean {
  const digits = [...pin].map(Number);
  if (digits.length < 2) return false;
  const step = (digits[1]! - digits[0]! + 10) % 10;
  if (step !== 1 && step !== 9) return false;
  return digits.every((d, i) => i === 0 || (d - digits[i - 1]! + 10) % 10 === step);
}

/** Why a PIN is too easy to guess, or null when it is acceptable. Never includes the PIN itself. */
export function pinWeakness(pin: string): string | null {
  if (!/^\d+$/.test(pin)) return "must contain digits only";
  for (let period = 1; period <= pin.length / 2; period++) {
    if (pin.length % period === 0 && pin === pin.slice(0, period).repeat(pin.length / period)) {
      return period === 1 ? "uses the same digit throughout" : "repeats a short pattern";
    }
  }
  if (isStraightRun(pin)) return "is a straight run of numbers";
  if (pin.length % 2 === 0 && [...pin].every((c, i) => i % 2 === 1 || c === pin[i + 1])) {
    return "is made of doubled digits";
  }
  if (pin === [...pin].reverse().join("")) return "reads the same backwards";
  if (pin.length === 4 && Number(pin) >= 1940 && Number(pin) <= 2039) return "looks like a year";
  if (COMMON_PINS.has(pin)) return "is a commonly used PIN";
  return null;
}

/** The full rule for a PIN someone is setting: format, length for the role, and weakness. Null means OK. */
export function pinPolicyError(pin: string, role: Role): string | null {
  if (!/^\d+$/.test(pin) || pin.length < PIN_MIN_LENGTH || pin.length > PIN_MAX_LENGTH) {
    return `PIN must be ${PIN_MIN_LENGTH} to ${PIN_MAX_LENGTH} digits`;
  }
  if (isPrivilegedRole(role) && pin.length < PRIVILEGED_PIN_LENGTH) {
    return `Owners and managers need a ${PRIVILEGED_PIN_LENGTH}-digit PIN`;
  }
  const weakness = pinWeakness(pin);
  return weakness ? `That PIN is too easy to guess: it ${weakness}. Choose a different PIN.` : null;
}
