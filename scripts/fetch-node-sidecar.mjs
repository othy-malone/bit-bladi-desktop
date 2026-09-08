#!/usr/bin/env node
/**
 * Downloads the portable Node.js runtime that Tauri spawns as a sidecar to
 * run the embedded server (see apps/pos/src-tauri/src/lib.rs) — Tauri
 * requires a sidecar binary's filename to end with the exact Rust target
 * triple, e.g. node-x86_64-pc-windows-msvc.exe. Not committed to git (it's
 * a ~70MB binary); this script fetches it once and is safe to re-run —
 * it skips the download if the file already exists.
 *
 * Only win-x64 is wired up here since this project currently only builds
 * a Windows installer (§ README "LAN deployment"). Add another entry to
 * TARGETS if a macOS/Linux build is ever needed.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pipeline } from "node:stream/promises";

const NODE_VERSION = "20.18.1";
const TARGETS = {
  "x86_64-pc-windows-msvc": {
    url: `https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-win-x64.zip`,
    archiveEntry: `node-v${NODE_VERSION}-win-x64/node.exe`,
    outExt: ".exe",
  },
};

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const binariesDir = path.join(root, "apps", "pos", "src-tauri", "binaries");
const triple = "x86_64-pc-windows-msvc"; // matches `rustc -vV` host on this project's build machine
const target = TARGETS[triple];
const outPath = path.join(binariesDir, `node-${triple}${target.outExt}`);

if (fs.existsSync(outPath)) {
  console.log(`Sidecar already present: ${outPath}`);
  process.exit(0);
}

fs.mkdirSync(binariesDir, { recursive: true });

console.log(`Downloading Node ${NODE_VERSION} (${triple})...`);
const res = await fetch(target.url);
if (!res.ok) throw new Error(`Download failed: ${res.status} ${res.statusText}`);

const tmpZip = path.join(binariesDir, "_node-download.zip");
await pipeline(res.body, fs.createWriteStream(tmpZip));

const { execFileSync } = await import("node:child_process");
const extractDir = path.join(binariesDir, "_extract");
fs.rmSync(extractDir, { recursive: true, force: true });
fs.mkdirSync(extractDir, { recursive: true });
// PowerShell's Expand-Archive rather than `tar`: this repo only targets
// Windows, and GNU tar (e.g. Git Bash's) misparses a `C:\...` destination
// as a `user@host:path` remote target.
execFileSync("powershell", [
  "-NoProfile",
  "-Command",
  `Expand-Archive -Path '${tmpZip}' -DestinationPath '${extractDir}' -Force`,
]);

fs.copyFileSync(path.join(extractDir, target.archiveEntry), outPath);
fs.rmSync(extractDir, { recursive: true, force: true });
fs.rmSync(tmpZip);

console.log(`Sidecar ready: ${outPath}`);
