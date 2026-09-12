# Bit Bladi POS — Operations Guide

How to run the POS day to day, keep its data safe, restore it, and move it to a
new computer. Written for the owner/manager of the restaurant. (Production
hardening, 2026-09-11.)

---

## 1. Where everything lives (Windows desktop install)

| What | Where |
|---|---|
| The app | `%LOCALAPPDATA%\Bit Bladi POS\` (`app.exe`, its `node.exe` server, `resources\`) |
| **The database** (every order, bill, payment, receipt, user) | `%APPDATA%\com.bitbladi.pos\bitbladi.db` |
| Session signing keys (generated on first run) | `%APPDATA%\com.bitbladi.pos\secrets.json` |
| Automatic/manual backups on this PC | `%APPDATA%\com.bitbladi.pos\backups\` |
| Backups copied off this PC | The folder set in **Settings → Backups** (USB drive, network share or cloud-synced folder) |
| Server log (orders, payments, errors, sign-ins) | `%APPDATA%\com.bitbladi.pos\logs\server.log` (+ `server.1.log` … `server.4.log`) |
| Desktop app log (startup, shutdown, server process) | `%LOCALAPPDATA%\com.bitbladi.pos\logs\desktop.log` |

`%APPDATA%` is `C:\Users\<you>\AppData\Roaming`; `%LOCALAPPDATA%` is
`C:\Users\<you>\AppData\Local`. Paste either into the File Explorer address bar.

The POS is **one computer**: its server only listens on that computer
(`127.0.0.1:4317`). Other tablets/PCs cannot reach it. See section 7 for what to
do if that computer dies.

---

## 2. Daily routine

1. **Open the business day** (Dashboard → Open Business Day) before the first order.
   Orders can't be taken without an open day; every screen says so.
2. During service: waiters order and print bills; the cashier takes payment.
3. **Verify non-cash payments** (Accountability → *Verify payments*): for each
   M-Pesa line, find its reference on the M-Pesa statement; for card, on the card
   terminal's report; then press **Confirm**. The person who recorded a payment
   cannot confirm it. Until confirmed, a payment shows **UNVERIFIED**.
4. **Close the business day** every night (Dashboard → Close Day): count the
   cash, confirm. This freezes the day's totals and makes a backup. Every screen
   shows a warning once the day has been open longer than *Settings → Warn when
   the business day has been open longer than* (default 18 hours).
5. Glance at **Settings → Backups**: it should say *Last good backup: … checked OK*.

---

## 3. Backups

### How they work
- **Automatic, daily.** While the POS is running it checks every 15 minutes (and
  one minute after it starts); once 24 hours have passed since the last good
  backup, it makes one. This does **not** depend on anyone closing the day.
- **Also:** every time the business day is closed, and whenever a manager presses
  **Backup Now** (Settings → Backups).
- **Safe while open.** SQLite's `VACUUM INTO` copies the live database
  consistently without stopping the POS.
- **Checked.** Each backup is written to a `.partial` file, opened as its own
  database and checked with SQLite's `integrity_check`, and only then renamed to
  `bitbladi-<UTC date-time>.db`. A damaged or half-written file never looks like
  a backup.
- **Recorded.** Every attempt — success or failure, with the reason — is kept
  and shown in Settings → Backups. Managers see a red banner on every screen if
  no good backup has been made for over a day, or if the off-PC copy failed.
- **Off this PC.** Set **Settings → Backups → Also copy every backup to this
  folder** to a full path (e.g. `E:\BitBladiBackups` on a USB drive, a network
  share `\\server\share\bitbladi`, or a OneDrive/Google Drive folder). Each
  backup is copied there and checked byte for byte. If the drive is unplugged,
  the backup on this PC still succeeds and the copy failure is reported.
- **Retention.** The newest 30 backups are kept in each place. The backup just
  made is never the one removed.

### This restaurant's setup (set 2026-09-12)
The copy folder is **`D:\BitBladi-Backups`** on the USB drive. **Keep that drive
plugged in.** While it is unplugged:

- backups still run and are still checked — but only on this PC's own disk;
- each one records a failed copy, and every manager screen shows a red banner;
- plug the drive back in, then press **Settings → Backups → Backup Now** and
  check the line says the copy succeeded.

That banner is the reminder — if it is showing, the restaurant currently has no
backup outside this computer.

### If backups are failing
Settings → Backups shows the reason. Common causes: the disk is full; the USB
drive is unplugged or its letter changed; the network folder can't be reached.
Fix the cause and press **Backup Now**.

---

## 4. Restoring a backup

> Never copy a backup over the live database while the POS is open.
> Never delete the current database — always set it aside first.

1. **Find the newest good backup.** Settings → Backups shows the last good one
   (date, size, "checked OK"). Files are in `%APPDATA%\com.bitbladi.pos\backups\`
   (or your off-PC folder), named `bitbladi-YYYY-MM-DDTHH-MM-SS-mmmZ.db` — the
   time is UTC. Ignore any `.partial` file.
2. **Stop the POS.** Close the POS window. Open Task Manager → Details and make
   sure there is no `app.exe` and no `node.exe` whose location is
   `...\AppData\Local\Bit Bladi POS\`. (The server stops together with the app.)
3. **Set the current database aside.** In `%APPDATA%\com.bitbladi.pos\`, rename
   `bitbladi.db` to `bitbladi.db.before-restore-<today>`. If files named
   `bitbladi.db-wal` or `bitbladi.db-shm` exist, rename them the same way (they
   belong to the old database).
4. **Put the backup in place.** Copy the chosen backup file into
   `%APPDATA%\com.bitbladi.pos\` and rename the copy to `bitbladi.db`.
5. **Start the POS.** If the backup is from an older version, the POS brings its
   database up to date by itself on start.
6. **Check the data.** Sign in as a manager. Look at: the Tables screen; the
   Accountability → Bills ledger (latest bills and payments); Reports for the day
   of the backup; the Audit Log (latest entries). Everything after the backup's
   time is expected to be missing.
7. **If the restore went wrong,** repeat step 2, delete the restored
   `bitbladi.db`, rename `bitbladi.db.before-restore-<today>` back to
   `bitbladi.db` (and its `-wal`/`-shm` if any), and start the POS again. You are
   back exactly where you started.

### Testing a backup without touching the real database
Run the installed server against a **copy**, on a different port, with the
printer switched off in that copy. In PowerShell:

```powershell
$test = "$env:TEMP\bitbladi-restore-test"
New-Item -ItemType Directory $test -Force | Out-Null
Copy-Item "$env:APPDATA\com.bitbladi.pos\backups\<backup file>.db" "$test\bitbladi.db"
$env:APP_DATA_DIR = $test; $env:PORT = "4318"
& "$env:LOCALAPPDATA\Bit Bladi POS\node.exe" "$env:LOCALAPPDATA\Bit Bladi POS\resources\server\apps\server\dist\standalone.js"
```

Then open `http://127.0.0.1:4318/api/v1/health` (should say `HEALTHY`). Stop it
with Ctrl+C and delete the test folder. The real database is never opened.

---

## 5. The sales reset of 2026-09-12

Done once, before the v0.3.0 install, so the restaurant could reopen on a
clean set of books: **KES 0 sales and no old transactions**, with the menu,
staff and stock left exactly as they were. `scripts/reset-sales.mjs` is what
ran, and it is the record of what happened.

Before it ran, the database held 100 orders, 58 payments and **KES 140,700**
of lifetime revenue. A full snapshot was taken first (`VACUUM INTO`,
integrity-checked, all 31 table row counts matched live) and kept at
`C:\Users\Poth\Bit Bladi Releases\pre-reset-backup-2026-09-12\`, with a
second copy set aside in place as `bitbladi.db.before-sales-reset-2026-09-12`.
**Neither may be deleted** — together they are the only way back to the
pre-reset history.

**What it cleared.** Orders and their items, kitchen tickets, bills, payments,
receipts, discounts, cancellation requests, table sessions, cashier shifts,
business days, expenses, cash withdrawals, refund requests and payment
discrepancies — and, in the stock ledger, the `SALE`/`SALE_REVERSED` rows
only. Nine unpaid orders (KES 10,250) were discarded deliberately, at the
owner's instruction.

**What it did not touch.** Users and PINs, menu categories and items, every
recipe, stock categories and items, manual stock movements (`STOCK_IN` and
the pre-existing `ADJUSTMENT` rows), payment methods, expense categories,
printers, settings, and `_prisma_migrations`.

### Four things to know when reading the stock history

- **`quantityOnHand` is authoritative and was not changed.** Not for a single
  one of the 53 stock items. The food that was sold had really been eaten;
  adding it back would have overstated the shelves.
- **The 15 "Opening balance at sales reset" rows are annotations, not
  arithmetic.** They mark where each item's sales history was cut, so the
  Stock page's history does not appear to jump for no reason. They are *not*
  a correcting entry, and nothing recomputes a balance from them — this
  schema stores no direction for an `ADJUSTMENT` (only a type and a positive
  quantity), so a stock movement's meaning has always lived in its note, not
  in arithmetic that can be replayed. The count on the item is the truth.
- **Order numbering was left running.** The next order is **#1101**, not
  #1001. Numbers already printed on tickets #1001–#1100 are never reused,
  even though the orders behind them are gone. Bills continue at #62,
  receipts at #5059, shifts at #2.
- **The audit log was preserved in full** — all 1,481 entries. It is the
  accountability record, not sales data, and this system does not delete it.

### Starting the POS after a reset

Two things differ from an ordinary morning, both expected:

1. **A manager must open a new business day before any order can be taken.**
   Deleting the old days leaves none open, so the POS refuses orders with
   *"No business day is open — ask a manager to open one before taking
   orders"* until a manager opens one from the dashboard.
2. **Everyone signs in again.** Refresh tokens were cleared, so all existing
   sessions ended.

### If it ever needs doing again

Take a backup, close the POS (no `app.exe`/`node.exe` from
`%LOCALAPPDATA%\Bit Bladi POS\`), then:

```bash
node scripts/reset-sales.mjs "%APPDATA%\com.bitbladi.pos\bitbladi.db"            # prints the plan, writes nothing
node scripts/reset-sales.mjs "%APPDATA%\com.bitbladi.pos\bitbladi.db" --confirm  # does it
```

Without `--confirm` it is a dry run. Add `--reset-counters` only if numbering
should restart from a fresh install's values (next order #1001) — which will
duplicate order numbers already printed on paper. The whole reset is one
transaction with foreign keys enforced, so a failure rolls back completely
rather than leaving the database half-cleared.

---

## 6. Logs, health and the audit trail

- **Server log** (`%APPDATA%\com.bitbladi.pos\logs\server.log`): one JSON line per
  event — every API request (method, path, status, duration, user id, request id),
  errors with their request id, backups, sign-in pauses. Rotates at 5 MB, keeps 5
  files. It never contains PINs, tokens, passwords or request bodies.
- **Desktop log** (`%LOCALAPPDATA%\com.bitbladi.pos\logs\desktop.log`): app start,
  the server process starting/stopping, orphan clean-up. 2 MB per file, 5 kept.
- **If staff see "Something went wrong (ref: abc123…)"**, search the server log
  for that ref — it is the request id.
- **Health:** `http://127.0.0.1:4317/api/v1/health` returns `HEALTHY` when the
  server and database both work, or `DATABASE_UNAVAILABLE` (HTTP 503).
- **Audit Log** (Dashboard → Audit Log) keeps who did what: sign-ins and failed
  sign-ins (`LOGIN_FAILED`, `LOGIN_LOCKED`), PIN changes, payments, voids,
  refunds, reprints, day open/close, settings changes.

---

## 7. If the POS computer dies (moving to a replacement PC)

The POS runs on one computer. To move it:

1. On the new PC, run the same (or newer) **installer** (see `docs/RELEASE.md`
   for where installers are kept). **Do not open the POS yet** — if it opens,
   close it.
2. Create the folder `%APPDATA%\com.bitbladi.pos\` if it doesn't exist.
3. Copy the newest good backup (from the off-PC backup folder) into it and
   rename it to `bitbladi.db`. If you also have the old `secrets.json`, copy it
   too (without it the POS makes new keys — everyone just signs in again).
4. Start the POS. Sign in with your usual PIN.
5. Set up the printer again (Printer settings) and the backup folder
   (Settings → Backups), then press **Backup Now**.
6. Check the data as in section 4, step 6.

If the POS was already opened on the new PC before step 3, it will show the
first-run "Set up this POS" screen. Close it, then follow steps 2–4 (replace the
empty `bitbladi.db` it created).

---

## 8. Sign-in security

- **PINs:** 4–6 digits; **owners and managers use 6**. Easy PINs are refused
  everywhere a PIN is set: the same digit (1111), runs (1234, 9876), repeating
  patterns (1212), doubled digits (1122), PINs that read the same backwards
  (1221), years (1990, 2024) and common keypad PINs (2580).
- **Forced change:** anyone who signs in with an easy PIN — or whose PIN a
  manager just set, or whose PIN someone else tried to take — is asked to choose
  a new PIN before they can do anything else. The server enforces this, not just
  the screen.
- **New staff:** the manager gives a starting PIN; at their first sign-in they
  must choose their own, so only they know it.
- **Wrong PINs:** after a few wrong PINs, each further wrong PIN waits longer
  before answering; after 10 in 15 minutes, sign-in pauses for up to 15 minutes
  with a countdown on screen. It always re-opens by itself — nobody can lock the
  restaurant out permanently. Failed and paused sign-ins are in the Audit Log.
- **Shared terminal:** the POS signs out after *Settings → Sign out after this
  many idle minutes* (default 15) with a one-minute warning. It never signs out
  while an order or payment is being saved, and an unsent cart is kept for the
  same person at the same table. Closing the window also signs out.
- **First run:** a brand-new install asks the Owner to create their account and
  choose a PIN. No PIN is ever generated, shown later, or saved to a file. An
  older install's `FIRST-RUN-OWNER-PIN.txt` is removed automatically at startup
  once the Owner has signed in (and that Owner is asked to choose a new PIN).
- **Tip:** create a second Owner account for a trusted person. If the only
  Owner forgets their PIN, a manager cannot reset an Owner's PIN.

---

## 9. Starting and stopping

- The POS starts automatically when Windows starts (and only one copy runs).
- Closing the window stops the app **and** its server.
- If the app is ever force-closed (Task Manager, a crash), Windows stops its
  server too (the server is tied to the app with a Windows Job Object). On the
  next start, the POS also stops any leftover server from an older run — but
  only if it is the POS's own `node.exe`; any other program on port 4317 is left
  alone and logged.

---

## 10. Known limits

- **One computer.** No second terminal, no automatic fail-over — the off-PC
  backup plus section 7 is the recovery plan.
- **M-Pesa and card are not checked automatically.** There is no M-Pesa (Daraja)
  or card-terminal connection; payments are recorded from the reference typed at
  the till and must be confirmed by a person (section 2, step 3).
- **The installer is not code-signed** (no certificate yet), so Windows
  SmartScreen may warn when installing. See `docs/RELEASE.md`.
