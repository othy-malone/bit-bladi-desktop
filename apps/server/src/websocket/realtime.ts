import type { Server } from "socket.io";
import type { Role } from "@bit-bladi/types";

/**
 * Services emit through here rather than importing the Socket.IO server
 * directly, so they work identically whether a socket server is running
 * (dev/prod) or not (tests, which never call setIo). See §38 — event names
 * are the fixed vocabulary; don't invent ad-hoc ones at call sites.
 */
let ioInstance: Server | null = null;

export function setIo(io: Server) {
  ioInstance = io;
}

export function emitToRole(role: Role, event: string, payload: unknown) {
  ioInstance?.to(`role:${role}`).emit(event, payload);
}

export function emitToRoles(roles: Role[], event: string, payload: unknown) {
  for (const role of roles) {
    emitToRole(role, event, payload);
  }
}

/** Broadcasts to every connected client — only for non-sensitive state like table status. */
export function emitBroadcast(event: string, payload: unknown) {
  ioInstance?.emit(event, payload);
}
