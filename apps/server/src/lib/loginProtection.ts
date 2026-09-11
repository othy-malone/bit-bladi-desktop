/**
 * Brute-force protection for PIN sign-in, on top of the per-IP rate limit in
 * auth.routes.ts (which pauses sign-in after 10 wrong PINs in 15 minutes).
 *
 * A PIN login names no account, so there is no single account to lock.
 * Instead, consecutive wrong PINs from the same place are slowed down — a
 * growing wait before the "incorrect PIN" answer — which makes working
 * through guesses far slower, without ever locking the restaurant out: one
 * correct PIN resets it, and it forgets entirely after 15 quiet minutes.
 */
const WINDOW_MS = 15 * 60 * 1000;
const FREE_ATTEMPTS = 3;
const MAX_DELAY_MS = 8000;

const streaks = new Map<string, { count: number; lastAt: number }>();

function keyFor(ip: string | null | undefined): string {
  return ip ?? "unknown";
}

/** 0 ms for the first few mistakes, then 1 s, 2 s, 4 s, capped at 8 s. */
export function failureDelayMs(consecutiveFailures: number): number {
  if (consecutiveFailures <= FREE_ATTEMPTS) return 0;
  return Math.min(MAX_DELAY_MS, 1000 * 2 ** (consecutiveFailures - FREE_ATTEMPTS - 1));
}

export function recordFailedPin(ip: string | null | undefined): { consecutiveFailures: number; delayMs: number } {
  const now = Date.now();
  const key = keyFor(ip);
  const previous = streaks.get(key);
  const count = previous && now - previous.lastAt < WINDOW_MS ? previous.count + 1 : 1;
  streaks.set(key, { count, lastAt: now });
  return { consecutiveFailures: count, delayMs: failureDelayMs(count) };
}

/** A correct PIN: forget the streak. Returns how many wrong PINs came just before it. */
export function clearFailedPins(ip: string | null | undefined): number {
  const key = keyFor(ip);
  const previous = streaks.get(key);
  streaks.delete(key);
  return previous && Date.now() - previous.lastAt < WINDOW_MS ? previous.count : 0;
}

/** What staff see while sign-in is paused — how long, and that it clears by itself. */
export function lockoutMessage(retryAfterSeconds: number): string {
  const minutes = Math.max(1, Math.ceil(retryAfterSeconds / 60));
  return `Too many incorrect PINs. Sign-in is paused for ${minutes} minute${minutes === 1 ? "" : "s"}, then it opens again by itself.`;
}
