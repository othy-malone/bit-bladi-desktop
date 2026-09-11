import type { Server as HttpServer } from "node:http";
import { Server } from "socket.io";
import { verifyAccessToken } from "../lib/jwt.js";
import { corsOrigins } from "../lib/env.js";
import { logger } from "../lib/logger.js";

/**
 * Real-time transport (§11, §38). Sockets authenticate with the same JWT
 * as REST — an unauthenticated or expired token is rejected before the
 * connection is accepted, and clients are placed in a role room so, e.g.,
 * a waiter's browser never receives another table's payment events.
 *
 * No domain events are emitted yet — that starts in the Kitchen phase
 * (order.created, kot.created, ...). This wires up the authenticated
 * transport so later phases only need to call `io.to(room).emit(...)`.
 */
export function initSocketServer(httpServer: HttpServer) {
  const io = new Server(httpServer, {
    cors: { origin: corsOrigins, credentials: true },
  });

  io.use((socket, next) => {
    const token = socket.handshake.auth?.token as string | undefined;
    if (!token) {
      return next(new Error("Authentication required"));
    }
    try {
      const payload = verifyAccessToken(token);
      // Same rule as middleware/auth.ts: a must-change-PIN session gets nothing else.
      if (payload.pcr) {
        return next(new Error("Choose a new PIN before continuing"));
      }
      socket.data.userId = payload.sub;
      socket.data.role = payload.role;
      next();
    } catch {
      next(new Error("Invalid or expired session"));
    }
  });

  io.on("connection", (socket) => {
    socket.join(`role:${socket.data.role}`);
    logger.info({ userId: socket.data.userId, role: socket.data.role }, "socket connected");

    socket.on("disconnect", () => {
      logger.info({ userId: socket.data.userId }, "socket disconnected");
    });
  });

  return io;
}
