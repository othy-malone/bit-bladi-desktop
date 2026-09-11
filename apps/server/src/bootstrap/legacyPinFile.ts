import fs from "node:fs";
import path from "node:path";
import bcrypt from "bcryptjs";
import type { PrismaClient } from "@prisma/client";

export const LEGACY_PIN_FILE_NAME = "FIRST-RUN-OWNER-PIN.txt";

type Log = { info: (msg: string) => void; warn: (msg: string) => void };

/**
 * Until 2026-09-11 a fresh install generated a random Owner PIN and wrote it
 * to FIRST-RUN-OWNER-PIN.txt in plain text. That file must not stay on disk
 * (production hardening C2), so this runs at every startup and retires it:
 *
 *  - PIN no longer works (the Owner changed it) → the file is just stale: delete it.
 *  - PIN still works and that Owner HAS signed in → delete it, and because the
 *    PIN sat in a readable file, the Owner must choose a new one next time.
 *  - PIN still works and that Owner has NEVER signed in → keep it for now:
 *    deleting it would lock them out of their own POS. It is removed at the
 *    first startup after they sign in.
 *
 * The PIN is read only to compare against the stored hash — it is never
 * logged, returned or written anywhere.
 */
export async function retireLegacyFirstRunPinFile(
  db: PrismaClient,
  appDataDir: string,
  log: Log = console
): Promise<"absent" | "removed" | "kept"> {
  const filePath = path.join(appDataDir, LEGACY_PIN_FILE_NAME);
  if (!fs.existsSync(filePath)) return "absent";

  const filePin = /PIN:\s*(\d{4,6})/.exec(fs.readFileSync(filePath, "utf-8"))?.[1];
  let holderId: string | null = null;
  if (filePin) {
    const owners = await db.user.findMany({ where: { role: "OWNER", isActive: true } });
    for (const owner of owners) {
      if (await bcrypt.compare(filePin, owner.pinHash)) {
        holderId = owner.id;
        break;
      }
    }
  }

  if (holderId) {
    const hasSignedIn = (await db.auditLog.count({ where: { userId: holderId, action: "LOGIN" } })) > 0;
    if (!hasSignedIn) {
      log.warn(
        `${LEGACY_PIN_FILE_NAME} is still present and its Owner has never signed in, so it is kept until they do. Sign in as the Owner to have it removed.`
      );
      return "kept";
    }
    await db.user.update({ where: { id: holderId }, data: { mustChangePin: true } });
  }

  fs.rmSync(filePath, { force: true });
  log.info(
    holderId
      ? `Removed the plain-text ${LEGACY_PIN_FILE_NAME}. The Owner will be asked to choose a new PIN at their next sign-in.`
      : `Removed a stale plain-text ${LEGACY_PIN_FILE_NAME} (its PIN no longer works).`
  );
  return "removed";
}
