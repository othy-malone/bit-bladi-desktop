import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    globalSetup: "./test/globalSetup.ts",
    setupFiles: ["./test/setupEnv.ts"],
    fileParallelism: false,
    // findUserByPin (pinAuth.ts) has no index to look up by — it's an O(n)
    // bcrypt-compare scan over every active user — and test.db is shared,
    // never reset between files in a run. Any login (in a beforeAll *or*
    // directly inside an it()) gets slower the more users earlier files in
    // the run have already created, which is run-order-dependent and not
    // something any one file controls. Both the default 10s hookTimeout
    // and the default 5s testTimeout were real, reproducible flakiness
    // here (confirmed directly this session: shift.test.ts and
    // printer.test.ts hit the hook timeout in their beforeAll; auth.test.ts
    // separately hit the *test* timeout on logins made directly inside
    // individual it() blocks) — purely from unrelated test files changing
    // vitest's recently-changed-file-first run order, not a hung/broken
    // test. Generous headroom on both regardless of where in the run a
    // file lands.
    // Raised again 2026-09-19, same cause, more files: the scan is O(users),
    // and every file adds its own. At 42 files a login costs roughly a
    // hundred bcrypt compares, so a beforeAll doing three of them was
    // overrunning 60s and taking the whole file down with it (documents and
    // finance, both of which pass on their own). The fix for the cause
    // belongs in findUserByPin — logging in should not depend on how many
    // staff exist — but that is production sign-in behaviour and not
    // something to change from inside a test config.
    hookTimeout: 180_000,
    // Individual tests sign in too, so they pay the same O(users) cost: the
    // one-printer KOT test took 114s in a full run purely getting through
    // logins, against a 60s limit, while passing in seconds on its own.
    testTimeout: 180_000,
  },
});
