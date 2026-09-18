import { createServer } from "node:http";
import { createApp } from "./app.js";
import { initSocketServer } from "./websocket/index.js";
import { setIo } from "./websocket/realtime.js";
import { env } from "./lib/env.js";
import { logger } from "./lib/logger.js";
import { ensureDefaultCategories } from "./services/expenseService.js";
import { ensureDefaultCategories as ensureDefaultInventoryCategories } from "./services/inventoryService.js";
import { startBackupScheduler } from "./services/backupService.js";
import { ensureOnlineOrderRecords } from "./bootstrap/onlineOrders.js";
import { prisma } from "./lib/prisma.js";

const app = createApp();
const httpServer = createServer(app);
setIo(initSocketServer(httpServer));

// Idempotent upsert (not gated on first-run) so an existing install that's
// merely upgrading to this feature also gets the default categories —
// unlike firstRunSeed, which only ever runs once, on a totally empty DB.
await ensureDefaultCategories();
await ensureDefaultInventoryCategories();
// Same reasoning: the ONLINE pseudo-table and the "Paid Online" payment
// method must exist on an install that merely upgraded into this feature,
// not only on a freshly migrated one.
await ensureOnlineOrderRecords(prisma);

const onListening = () => {
  logger.info(`Bit Bladi server listening on ${env.HOST ?? "0.0.0.0"}:${env.PORT}`);
  // Daily automatic backups — independent of anyone closing the day.
  startBackupScheduler();
};

// Only in standalone desktop mode (HOST=127.0.0.1, set by standalone.ts):
// if a previous run's process was left orphaned (e.g. the app was
// force-killed rather than closed normally) it may still be holding this
// port. Something is already serving the API in that case, so exit quietly
// instead of crashing with an unhandled 'error' event and a stack trace —
// the frontend still works, just against the older process. This must NOT
// apply to a real LAN deployment (HOST unset) — there, a port conflict is a
// genuine problem (e.g. a stuck process from a bad restart) that a process
// manager like pm2 needs to see as a real crash to retry/alert on, not a
// clean exit(0) it has no reason to treat as a failure.
httpServer.on("error", (err: NodeJS.ErrnoException) => {
  if (err.code === "EADDRINUSE" && env.HOST === "127.0.0.1") {
    logger.warn(`Port ${env.PORT} already in use — assuming another instance is already serving, exiting.`);
    process.exit(0);
  }
  throw err;
});

if (env.HOST) {
  httpServer.listen(env.PORT, env.HOST, onListening);
} else {
  httpServer.listen(env.PORT, onListening);
}
