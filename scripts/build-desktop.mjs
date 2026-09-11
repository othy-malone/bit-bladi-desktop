#!/usr/bin/env node
/**
 * Assembles the self-contained server bundle that ships inside the Tauri
 * desktop installer (apps/pos/src-tauri/resources/server). Tauri's Rust
 * side spawns a portable Node.js sidecar pointed at this bundle's entry
 * file — see apps/pos/src-tauri/src/lib.rs — so an installed copy never
 * needs a separately-running server, Node, or an internet connection.
 *
 * Steps:
 *   1. Build the workspaces the server needs at runtime (types, validation,
 *      server itself) — plain `tsc --build`, same as any other build.
 *   2. Trace the real runtime file graph (@vercel/nft) from two entry
 *      points — the standalone server entry and the Prisma CLI (needed at
 *      runtime to run `migrate deploy` on first launch) — and copy exactly
 *      those files into the bundle, preserving their path relative to the
 *      repo root. This pulls in only the node_modules actually used
 *      (including Prisma's native query-engine binary) without a second,
 *      registry-hitting `npm install` and without the internal workspace
 *      packages (@bit-bladi/types, @bit-bladi/validation) needing to be
 *      published anywhere.
 *   3. packages/types and packages/validation are developed with their
 *      package.json `main` pointing straight at `src/index.ts` (so Vite/tsx
 *      resolve live TS source with no build step in normal dev) — that
 *      does not work under a plain `node` runtime with no TS loader. Only
 *      inside this bundle, overwrite their copied package.json to point at
 *      the `dist` output built in step 1 instead.
 *   4. Copy prisma/schema.prisma + migrations (read directly by the CLI,
 *      not `import`ed, so NFT never sees them) and the server's static
 *      assets (the receipt/bill logo).
 */
import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { nodeFileTrace } from "@vercel/nft";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const resourcesDir = path.join(root, "apps", "pos", "src-tauri", "resources", "server");

function rel(...segments) {
  return path.join(root, ...segments);
}

// This repo lives inside a OneDrive-synced folder, and OneDrive's
// background sync process briefly locks files while it notices and
// re-uploads a bulk change to resources/server (900+ files rewritten every
// build) — a plain rmSync/cpSync can land in that window and fail with
// EPERM/EBUSY even though nothing else on the machine is using the file.
// Retrying after a short pause is the standard, safe way to ride out a
// transient lock like this (as opposed to one held by something actually
// still using the file, which retrying would not fix).
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function retryOnTransientLock(fn, { attempts = 5, delayMs = 400 } = {}) {
  for (let attempt = 1; ; attempt++) {
    try {
      return fn();
    } catch (err) {
      const transient = err.code === "EPERM" || err.code === "EBUSY" || err.code === "ENOTEMPTY";
      if (!transient || attempt >= attempts) throw err;
      console.warn(`  ${err.code} (attempt ${attempt}/${attempts}), likely OneDrive sync — retrying...`);
      await sleep(delayMs);
    }
  }
}

/** Where cargo puts this app's build (the .cargo/config.toml target-dir, unless CARGO_TARGET_DIR overrides it). */
function cargoTargetDir() {
  if (process.env.CARGO_TARGET_DIR) return process.env.CARGO_TARGET_DIR;
  const config = rel("apps/pos/src-tauri/.cargo/config.toml");
  if (fs.existsSync(config)) {
    const match = /target-dir\s*=\s*"([^"]+)"/.exec(fs.readFileSync(config, "utf-8"));
    if (match) return path.resolve(rel("apps/pos/src-tauri"), match[1]);
  }
  return rel("apps/pos/src-tauri/target");
}

/**
 * Every compiled server file in the bundle must come from a source file that
 * still exists — otherwise a deleted module (e.g. an old receipt layout)
 * would quietly keep shipping inside the installer (production hardening L5).
 */
function assertNoStaleServerFiles() {
  const distDir = path.join(resourcesDir, "apps", "server", "dist");
  const stale = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "assets") walk(full);
      } else if (entry.name.endsWith(".js")) {
        const relative = path.relative(distDir, full).replace(/\.js$/, ".ts");
        if (!fs.existsSync(rel("apps/server/src", relative))) stale.push(relative);
      }
    }
  };
  walk(distDir);
  if (stale.length) {
    throw new Error(`Stale compiled files with no source would ship in the installer: ${stale.join(", ")}`);
  }
}

console.log("[1/4] Cleaning old build output, then building server + shared packages...");
// `tsc --build` never deletes the compiled output of a source file that was
// removed, and skips emitting entirely when its .tsbuildinfo says nothing
// changed — so start every release build from nothing (production hardening L5).
for (const workspace of ["apps/server", "packages/types", "packages/validation"]) {
  await retryOnTransientLock(() => fs.rmSync(rel(workspace, "dist"), { recursive: true, force: true }));
  for (const file of fs.readdirSync(rel(workspace)).filter((f) => f.endsWith(".tsbuildinfo"))) {
    fs.rmSync(rel(workspace, file), { force: true });
  }
}
execSync("npm run build -w packages/types -w packages/validation -w apps/server", {
  cwd: root,
  stdio: "inherit",
});

console.log("[2/4] Resetting resources/server bundle (and the copy inside the cargo target)...");
await retryOnTransientLock(() => fs.rmSync(resourcesDir, { recursive: true, force: true }));
fs.mkdirSync(resourcesDir, { recursive: true });
// Tauri copies resources into the target folder without removing files that
// no longer exist in the source, so clear that copy too.
for (const profile of ["release", "debug"]) {
  const copied = path.join(cargoTargetDir(), profile, "resources", "server");
  await retryOnTransientLock(() => fs.rmSync(copied, { recursive: true, force: true }));
}

console.log("[3/4] Tracing runtime files (server entry + Prisma CLI)...");
const entries = [rel("apps/server/dist/standalone.js"), rel("node_modules/prisma/build/index.js")];
const { fileList } = await nodeFileTrace(entries, { base: root });

let copied = 0;
for (const file of fileList) {
  const src = path.join(root, file);
  if (!fs.existsSync(src) || fs.statSync(src).isDirectory()) continue;
  const dest = path.join(resourcesDir, file);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  await retryOnTransientLock(() => fs.copyFileSync(src, dest));
  copied++;
}
console.log(`  copied ${copied} traced files`);

console.log("[4/4] Copying prisma schema/migrations, server assets, and patching workspace package.json files...");
fs.mkdirSync(path.join(resourcesDir, "prisma"), { recursive: true });
await retryOnTransientLock(() =>
  fs.copyFileSync(rel("prisma/schema.prisma"), path.join(resourcesDir, "prisma", "schema.prisma"))
);
await retryOnTransientLock(() =>
  fs.cpSync(rel("prisma/migrations"), path.join(resourcesDir, "prisma", "migrations"), { recursive: true })
);

const assetsSrc = rel("apps/server/dist/assets");
if (fs.existsSync(assetsSrc)) {
  await retryOnTransientLock(() =>
    fs.cpSync(assetsSrc, path.join(resourcesDir, "apps/server/dist/assets"), { recursive: true })
  );
}

assertNoStaleServerFiles();

// packages/types and packages/validation are npm-workspace symlinks in
// node_modules/@bit-bladi/* — @vercel/nft dereferences symlinks, so it
// traced (and the loop above copied) their real source files under
// packages/<name>/src, which nothing at runtime actually resolves to:
// Node looks up the bare specifier "@bit-bladi/validation" via
// node_modules/@bit-bladi/validation, which does not exist anywhere
// inside this bundle, so resolution would otherwise climb all the way up
// past the bundle into the real dev machine's repo — exactly what must
// never happen for an installer meant to run standalone on another
// computer. Discard those dead traced copies and instead materialize real
// node_modules/@bit-bladi/<pkg> directories, pointed at the dist/ build
// (a plain node runtime with no TS loader can't resolve their normal
// main: "./src/index.ts", which is fine for Vite/tsx in dev but not here).
await retryOnTransientLock(() => fs.rmSync(path.join(resourcesDir, "packages"), { recursive: true, force: true }));
for (const pkg of ["types", "validation"]) {
  const srcPkgJsonPath = rel("packages", pkg, "package.json");
  if (!fs.existsSync(srcPkgJsonPath)) continue;
  const pkgJson = JSON.parse(fs.readFileSync(srcPkgJsonPath, "utf-8"));
  pkgJson.main = "./dist/index.js";
  pkgJson.types = "./dist/index.d.ts";
  const destDir = path.join(resourcesDir, "node_modules", "@bit-bladi", pkg);
  fs.mkdirSync(destDir, { recursive: true });
  fs.writeFileSync(path.join(destDir, "package.json"), JSON.stringify(pkgJson, null, 2));
  fs.cpSync(rel("packages", pkg, "dist"), path.join(destDir, "dist"), { recursive: true });
}

console.log(`Done — bundle at ${resourcesDir}`);
