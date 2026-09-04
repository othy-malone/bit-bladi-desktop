import pino from "pino";
import { env } from "./env.js";

/**
 * Structured logging (§34). Never log request bodies wholesale — auth
 * payloads and payment details must be logged as summaries, not raw dumps,
 * so passwords/secrets never end up in a log file.
 */
export const logger = pino({
  level: env.NODE_ENV === "test" ? "silent" : "info",
  transport:
    env.NODE_ENV === "development"
      ? { target: "pino-pretty", options: { colorize: true, translateTime: "HH:MM:ss" } }
      : undefined,
});
