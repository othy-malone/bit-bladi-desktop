import fs from "node:fs";
import path from "node:path";

/**
 * A small size-based rotating log file: server.log, then server.1.log …
 * server.N.log (newest to oldest). When server.log would pass maxBytes, the
 * files shift down one place and the oldest is removed, so the logs can never
 * fill the disk. Writes are synchronous — a POS writes little, and a line is
 * then on disk before the next request, even if the app is killed.
 *
 * No extra npm dependency (and nothing that runs in a worker thread, which
 * the desktop bundle couldn't trace).
 */
export class RotatingFileStream {
  private fd: number;
  private size: number;

  constructor(
    private readonly file: string,
    private readonly maxBytes = 5 * 1024 * 1024,
    /** Total files kept, including the current one. */
    private readonly keep = 5
  ) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.fd = fs.openSync(file, "a");
    this.size = fs.fstatSync(this.fd).size;
  }

  private rotatedName(n: number): string {
    return this.file.replace(/(\.log)?$/, `.${n}.log`);
  }

  private rotate() {
    fs.closeSync(this.fd);
    try {
      fs.rmSync(this.rotatedName(this.keep - 1), { force: true });
      for (let n = this.keep - 2; n >= 1; n--) {
        const from = this.rotatedName(n);
        if (fs.existsSync(from)) fs.renameSync(from, this.rotatedName(n + 1));
      }
      fs.renameSync(this.file, this.rotatedName(1));
    } catch {
      // Something held a file open (rare on Windows) — keep appending to the
      // current file rather than lose log lines; the next rotation retries.
    }
    this.fd = fs.openSync(this.file, "a");
    this.size = fs.fstatSync(this.fd).size;
  }

  write(chunk: string): boolean {
    const bytes = Buffer.byteLength(chunk);
    if (this.size > 0 && this.size + bytes > this.maxBytes) {
      this.rotate();
    }
    fs.writeSync(this.fd, chunk);
    this.size += bytes;
    return true;
  }
}
