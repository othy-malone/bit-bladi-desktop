import { cpSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// tsc only compiles .ts files — static assets referenced by path (the
// receipt/bill logo image) need a separate copy into dist/ so a production
// build (`node dist/server.js`) can still find them at the same relative
// path the source code resolves via import.meta.url.
const root = path.dirname(fileURLToPath(import.meta.url));
const src = path.join(root, "..", "src", "assets");
const dest = path.join(root, "..", "dist", "assets");

if (existsSync(src)) {
  cpSync(src, dest, { recursive: true });
  console.log(`Copied assets: ${src} -> ${dest}`);
}
