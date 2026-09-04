import { createServer } from "node:http";
import { createApp } from "./app.js";
import { initSocketServer } from "./websocket/index.js";
import { setIo } from "./websocket/realtime.js";
import { env } from "./lib/env.js";
import { logger } from "./lib/logger.js";

const app = createApp();
const httpServer = createServer(app);
setIo(initSocketServer(httpServer));

httpServer.listen(env.PORT, () => {
  logger.info(`Bit Bladi server listening on port ${env.PORT}`);
});
