import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import pino from "pino";
import { afterAll, describe, expect, it } from "vitest";
import { RotatingFileStream } from "../../src/lib/rotatingFileStream.js";
import { loggerOptions } from "../../src/lib/logger.js";

/** Production hardening H2: the server log can't fill the disk and never holds a secret. */

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

describe("rotating server log", () => {
  it("starts a new file at the size limit and keeps a fixed number of them", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bitbladi-log-"));
    dirs.push(dir);
    const stream = new RotatingFileStream(path.join(dir, "server.log"), 100, 3);
    for (let i = 0; i < 20; i++) stream.write(`${"x".repeat(40)}\n`);

    expect(fs.readdirSync(dir).sort()).toEqual(["server.1.log", "server.2.log", "server.log"]);
    for (const file of fs.readdirSync(dir)) {
      expect(fs.statSync(path.join(dir, file)).size).toBeLessThanOrEqual(100);
    }
  });
});

describe("log redaction", () => {
  it("never writes PINs, tokens or authorization headers, wherever they appear", () => {
    const lines: string[] = [];
    const log = pino({ ...loggerOptions(), level: "info" }, { write: (line: string) => void lines.push(line) });
    log.info(
      {
        pin: "SECRET-PIN",
        newPin: "SECRET-NEWPIN",
        refreshToken: "SECRET-REFRESH",
        body: { accessToken: "SECRET-ACCESS", currentPin: "SECRET-CURRENT" },
        req: { headers: { authorization: "Bearer SECRET-JWT" } },
      },
      "an event"
    );
    const out = lines.join("");
    for (const secret of ["SECRET-PIN", "SECRET-NEWPIN", "SECRET-REFRESH", "SECRET-ACCESS", "SECRET-CURRENT", "SECRET-JWT"]) {
      expect(out).not.toContain(secret);
    }
    expect(out).toContain("[REDACTED]");
    expect(out).toContain('"service":"bit-bladi-server"');
  });
});
