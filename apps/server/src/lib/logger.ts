import path from "node:path";
import pino, { type Level, type LoggerOptions } from "pino";
import { env } from "./env.js";
import { RotatingFileStream } from "./rotatingFileStream.js";

/**
 * Structured logging (§34, production hardening H2). One JSON line per event
 * with an ISO timestamp, level, service and the event's own fields (a request
 * id, the user id, what happened).
 *
 * Never logged: PINs, tokens, passwords, authorization headers — any such
 * field is replaced with [REDACTED] wherever it appears — and request bodies
 * are not logged at all (see middleware/requestLogger.ts).
 *
 * Where: with LOG_DIR set (the desktop build sets it next to the database),
 * lines go to a rotating server.log there (5 MB × 5 files) as well as the
 * console; in development, pretty console output; in tests, nothing.
 */
export const REDACT_PATHS = [
  "pin",
  "currentPin",
  "newPin",
  "pinHash",
  "password",
  "token",
  "accessToken",
  "refreshToken",
  "authorization",
  "*.pin",
  "*.currentPin",
  "*.newPin",
  "*.pinHash",
  "*.password",
  "*.token",
  "*.accessToken",
  "*.refreshToken",
  "*.authorization",
  "req.headers.authorization",
  "req.headers.cookie",
];

export function loggerOptions(): LoggerOptions {
  return {
    level: env.LOG_LEVEL ?? (env.NODE_ENV === "test" ? "silent" : "info"),
    base: { service: "bit-bladi-server", pid: process.pid },
    timestamp: pino.stdTimeFunctions.isoTime,
    redact: { paths: REDACT_PATHS, censor: "[REDACTED]" },
  };
}

function createLogger() {
  const options = loggerOptions();
  if (env.LOG_DIR) {
    const level = (options.level === "silent" ? "info" : options.level) as Level;
    const file = new RotatingFileStream(path.join(env.LOG_DIR, "server.log"));
    return pino(options, pino.multistream([{ stream: file, level }, { stream: process.stdout, level }]));
  }
  if (env.NODE_ENV === "development") {
    return pino({
      ...options,
      transport: { target: "pino-pretty", options: { colorize: true, translateTime: "HH:MM:ss" } },
    });
  }
  return pino(options);
}

export const logger = createLogger();
