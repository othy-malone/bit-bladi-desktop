# Bit Bladi POS — Releases, Rollback and Signing

(Production hardening H3/L5, 2026-09-11.)

## 1. Versions

Semantic versions: `MAJOR.MINOR.PATCH`. A release sets the **same** version in
all of these, in one commit:

| File | Field |
|---|---|
| `package.json` (root) | `version` |
| `apps/server/package.json` | `version` |
| `apps/pos/package.json` | `version` |
| `apps/pos/src-tauri/tauri.conf.json` | `version` (becomes the installer's version and file name) |
| `apps/pos/src-tauri/Cargo.toml` | `version` |
| `packages/types/src/dto.ts` | `APP_VERSION` (reported by `/api/v1/health`) |
| `package-lock.json` (root) | the `version` npm records for the root, `apps/server` and `apps/pos` — do not hand-edit: bump the five files above, then run `npm install --package-lock-only`, which rewrites exactly those three fields and touches no dependency |
| `apps/pos/src-tauri/Cargo.lock` | the `version` of the `app` package — set it with the others; it had stayed at `0.6.0` since that release because a build rewrites it locally and the change was never committed (found and fixed in 0.9.0) |

The five `packages/*` and `e2e` workspaces keep their own `0.1.0` and are
deliberately NOT part of this set — they are internal and unpublished, and the
lockfile mirrors whatever their own `package.json` says.

`package-lock.json` was added to this list on 2026-09-22 because it had been
left out of it: it still recorded `0.1.0` from before the 0.2.0 release and so
never matched any tagged release from 0.2.0 through 0.6.0. It is cosmetic — npm
does not resolve dependencies from the root version — but a lockfile that
disagrees with the tag it is committed under is a trap for anyone auditing a
release later.

The release commit is tagged `vMAJOR.MINOR.PATCH` (e.g. `v0.2.0`). What is
installed at the restaurant must always be a tagged commit — never uncommitted
work.

| Version | What |
|---|---|
| 0.1.0 | Everything up to the receipt/bill/KOT documents (installed 2026-09-11 21:21). Its installer is archived (section 3). |
| 0.2.0 | Production hardening: PIN policy + forced change, first-run setup, verified daily backups with off-PC copy, logging, health, business-day warnings, payment verification list, idle sign-out, integrity guards, orphan-process safety. |
| 0.3.0 | Menu ↔ stock linking: TRACKED/NOT_LINKED/BROKEN link status on each dish, a refusal to deactivate a stock item a recipe still uses, case-insensitive duplicate names, duplicate-stock merge (Stock page + `POST /inventory/items/:id/merge`), rename/change-unit on a stock item without converting the count, units shown beside every recipe amount, and `scripts/inventory-audit.mjs`. No change to the deduct-on-sale / restore-on-cancel engine itself. **Built and archived, never installed** — superseded by 0.4.0, which contains all of it. |
| 0.4.0 | Everything in 0.3.0, plus the shortage accountability workflow: responsibility as a *person and an amount* rather than a role bucket (shared between several people), the signed SHORTAGE / ACCOUNTABILITY FORM as a printable document, manager review → assign → sign → approve → post, a recovery ledger that keeps staff repayments out of revenue while a customer settling their bill goes through the ordinary payment path, explicit partial write-off, and the workflow controls inside the existing Accountability screen. Also the fixes from two adversarial reviews: 7 accountability defects, 8 inventory defects (including manual stock movements silently losing each other under concurrency), and a repairable broken recipe line. |

| 0.4.1 | Fixes garbled characters on the printed accountability form: ticket text goes to the printer as raw UTF-8 with no code-page command, so the em dashes the new form used arrived as unrelated glyphs (Chinese-looking on the XP-80, which defaults to a CJK page). The form is now plain ASCII, and `toPrintableText` folds typographic punctuation to ASCII at both points where ticket text becomes bytes, so no document — or typed reason — can reintroduce it. No schema change. |

| 0.4.2 | Printers become stations. Adds a BILL role beside KOT/RECEIPT/ALL so a waiter station and a cashier station can each have their own printer, and replaces the old undefined printer lookup with deterministic chains — KOT: KOT>BILL>ALL, bill: BILL>RECEIPT>ALL, receipt/accountability/shift report: RECEIPT>ALL — ties broken oldest-first. Printer Settings becomes a list: add, edit, deactivate, remove, test print, role selector, and a live panel showing where each document would actually go. No schema change: Printer.type is plain TEXT, so a single ALL printer keeps behaving exactly as before. |

| 0.4.3 | Every launch of the POS shortcut opens another POS window (launch four times, four POS screens) instead of only focusing the one already open. All windows run in the one app process and share its single embedded server and database — no second server, no separate database. Closing a window closes just that one; closing the last one stops the server as before. Each window now keeps its own sign-in (the desktop app stores the session per window), so different staff can be signed in to different windows without taking over each other's session; after installing, staff sign in once more. No schema change. **Built and archived, never installed** — superseded by 0.4.4, which contains all of it. |

| 0.4.4 | Everything in 0.4.3, plus: the sign-in screen waits for the POS service instead of failing. The login screen appears about a second after launch, but the embedded server needs 5–30 s to start (55 s measured on a cold start while Windows scanned new files), and a PIN typed into that gap got "Can't reach the POS service". Now a "Starting the POS..." card replaces the PIN pad until the service answers, sign-in opens by itself, and a sign-in that cannot reach the service returns to that card instead of the error. The Owner-setup check on a brand-new install also waits (asked too early, it showed the PIN pad instead of setup). The desktop app also revokes any sign-in token an older version left in the WebView's localStorage. No server or schema change. |

| 0.5.0 | Everything in 0.4.4, plus **Online ordering**. A new Online tile beside the tables opens its own list of open online orders; each one is its own session, order number and bill, so several online orders can run at once without ever merging. Optional customer name, phone, delivery address, rider and notes live on the order. Settlement adds a fourth payment method, "Paid Online", for money the delivery platform already collected: it counts as revenue in the business day, the daily summary and every sales report, but is deliberately on no reconciliation rail, so it can never inflate expected cash or create an M-Pesa/card shortage at shift close. Manager → Reports gains **Sales by Order Type** (Dine-In / Online). Take away is NOT an order type — it is sold as ordinary menu items ("Take Away Chicken", "Take Away Packaging") priced in Menu Management, which already flow through the KOT, bill, receipt, stock and reconciliation like any other item. Dine-in is unchanged; KOT/bill/receipt printing, the bill lock and manager-only reprint, stock deduction, shifts, discrepancies and shortage accountability all treat an online order as the ordinary sale it is. |

| 0.5.1 | Everything in 0.5.0, plus two fixes from the floor. **Online payments now record where the money actually arrived**: an online order can be settled Cash, M-Pesa, Card or "Paid Online", and that choice decides the balance it lands in — cash at the door counts in Cash and in the drawer at shift close, while only "Paid Online" stays off every reconciliation rail as its own total. Before this the cashier screen offered "Paid Online" alone on an online order, so a delivery paid in cash had nowhere truthful to go. The dashboard gains a Paid Online tile (kept out of Total Revenue, which stays Cash + M-Pesa + Card — the money the business actually holds), and Manager > Reports gains "Online Orders — Where the Money Arrived". **Menu items can be renamed**: the Menu Management card never offered a rename control, and deletion is refused once a dish has order history, so a misspelled dish that had been ordered even once could never be corrected. Renaming to a name already used now says which dish is in the way instead of failing with "Something went wrong" and a reference number, and "Chicken"/"chicken" are treated as the same dish, for menu items and categories alike. A uniqueness clash anywhere in the system can no longer surface as an unexplained 500. No schema change and no migration. |

| 0.5.2 | Everything in 0.5.1, plus **the owner can permanently delete a stock item**, and a stock item is no longer held hostage by a dish that is already off the menu. Deleting is owner-only (managers keep every reversible action — record movement, rename, re-categorise, merge, deactivate) and stands behind an explicit "Delete permanently?" confirmation naming what goes. It removes the item, its whole movement ledger and any dormant recipe lines in one transaction. It cannot touch order history: nothing in the order → bill → payment → receipt chain references a stock item (an order line points at a menu item and carries its own name/price snapshot), so past orders still read back in full, receipts still reprint and revenue is unchanged; cancelling such an order afterwards is a clean no-op. Since nothing is recoverable, the audit entry records the name, unit, quantity on hand, how many ledger rows were destroyed and which dishes lost a recipe line. Deleting and deactivating are now both blocked only by a dish that is **still on the menu** — a disabled dish's recipe is dormant and cannot under-deduct, which is what previously trapped a prepared dish's stock item with no duplicate to merge it into ("Kuku Soup"). No schema change and no migration. |

| 0.6.0 | Everything in 0.5.2, plus **a dish that has already been sold can be deleted**. It never could before: `OrderItem.menuItemId` was a NOT NULL foreign key, so the menu row had to stay alive purely to satisfy it, and a dish mistyped once and sold once could never be removed. Nothing in the server ever reads through that link — every receipt, bill, KOT, report and API response renders from the order line's own `nameSnapshot`/`priceSnapshot` — so the column is now nullable with `ON DELETE SET NULL`. Deleting the dish clears the link and leaves the order line whole: past orders still total the same, receipts still reprint, and the dish still appears by name in the product report. Deleting a **sold** dish is owner-only, matching stock items; a dish nobody ever ordered stays deletable by any manager, and a dish still on the menu must be disabled first. |

| 0.7.0 | Everything in 0.6.0, plus **online settlement**: where an online order's money actually goes. The rule is that `ONLINE` says where the *order* came from, not where the *money* went. An online order settled at the counter is now an ordinary Cash, M-Pesa or Card payment carrying an "Online Cash"/"Online M-Pesa"/"Online Card" channel, so its money lands in the ordinary Cash, M-Pesa and Card balances — there is no separate financial "Online" account. The online bill offers exactly those three buttons; a dine-in bill keeps exactly the five it has always had (Cash, the three M-Pesa rails, Card) and no "Online ..." option ever appears on it. **"Paid Online" stops being a settlement button and becomes a state**: money the delivery platform already collected is recorded by its own *Mark as paid online* action on the online bill, not picked from the method list, and every payment already recorded against it is untouched. **Shift close gains a sixth reconciliation rail**, `MPESA_ONLINE`, with a counted column of its own: before this, M-Pesa taken for an online order was on no rail at all, so the expected M-Pesa figure was short by exactly that amount while the cashier's statement included it, and every close raised a false overage against whichever rail the money really arrived on. The final shift report gains a matching **Online M-Pesa** line on screen, in the PDF and on the printed ticket, so the four M-Pesa lines still add up to the M-Pesa inside Total Sales; the printed ticket also gains the **Paid Online ... (not in drawer)** line the PDF and screen already had, which it had been missing since 0.5.0. **Total Revenue on the manager dashboard now includes Paid Online** (`Cash + M-Pesa + Card + Paid Online`) — it previously stopped at the three drawer rails, which left Paid Online off the headline figure entirely and supersedes what the 0.5.1 row says about it. Internally, `SHIFT_COUNT_FIELD_BY_RAIL` becomes the single place rail keys and counted columns are tied together and `PaymentRail["key"]` derives from it, so a rail added without a counted column no longer compiles; it replaced four hand-kept copies of that map, two of which had already drifted. Dine-in settlement, KOT/bill/receipt printing, stock deduction, discrepancies and shortage accountability are all unchanged. |

| 0.7.1 | The **traceable rebuild of 0.7.0** — same behaviour, a source you can actually check. 0.7.0 shipped from commit `c5fe35d2...`, which was later lost from the repository along with its tag, so nothing could verify what was inside the binary running at the restaurant. The whole feature set was rebuilt from scratch, re-verified, and committed; this release exists to replace that untraceable binary with one built from a commit that exists. It also carries the fixes found while rebuilding: the printed shift ticket gains the **Paid Online ... (not in drawer)** line, `railForPayment`/`railForDiscrepancy` stop looking the cash rail up by list position, the unused counted field is added to `shiftActualsSchema`, and `package-lock.json` joins the release-file checklist (section 1) after recording `0.1.0` since before 0.2.0. **No schema change and NO new migration** — `20260919170000_shift_mpesa_online_counted` shipped in 0.7.0 and is already applied on the restaurant database, so upgrading 0.7.0 → 0.7.1 touches no data at all. |

> **0.7.0 adds one database migration**
> (`20260919170000_shift_mpesa_online_counted`). It is additive only — a
> single nullable column, `CashierShift.mpesaOnlineCounted`, with no table
> rebuild — so the integrity guards of `20260911230000` are untouched and
> nothing can be silently dropped. It reads as NULL ("not counted") on every
> shift closed before it existed, exactly as the three existing M-Pesa
> counted columns do for shifts older than they are.
>
> **BACK UP THE LIVE DATABASE IMMEDIATELY BEFORE INSTALLING 0.7.0.** The
> migration runs automatically on first launch of the new version and cannot
> be undone in place: rolling 0.7.0 back means restoring that backup (section
> 5). Take it after the last shift is closed and before the installer runs,
> and verify the copy opens before proceeding — an additive migration is
> still a one-way door on a database with no backup.
>
> **0.7.0 was installed on 2026-09-19 at 23:05** and the migration ran on
> first launch at 23:06:01, recorded in `_prisma_migrations` and never rolled
> back. Its `NOTES.txt` says "NOT INSTALLED" — that line was written at 23:01,
> four minutes before the install, and was never updated. The archive is kept
> as `0.7.0-superseded-20260919` with a correction at the top of its notes,
> because it is the provenance record for what ran in production.

| 0.8.0 | Everything in 0.7.1, plus **the customer's name and delivery address on the printed bill and receipt**. An online order's delivery details existed only on screen; whoever carried the food out had nothing on paper. They now print directly under the `Table:` line on both documents, where the person picking the order up looks first. A long address wraps onto its own lines instead of running off the 48-column ticket — the label keeps its line and the address is indented underneath — and because it reuses the existing document rows, the thermal ticket, the receipt PDF and the on-screen preview all show the same thing. Either field prints only if the order actually has it, and a **dine-in bill is untouched**: the block is keyed off the table being an ONLINE one, so a table bill can never grow a "Deliver to:" line however those columns were filled in. The **KOT deliberately carries no customer details** (product decision, 2026-09-22) — the kitchen cooks from the items and the note, exactly as it always has. **No schema change and no migration.** |
| 0.9.0 | Everything in 0.8.0, plus five changes. **Sales history by date**: Manager > Dashboard and Manager > Reports gain a *Sales date* calendar, and Today becomes the live view of the same report rather than a running total — so yesterday's report is never lost when the date moves on. Every figure (Gross/Discounts/Net Sales, transactions, payment breakdown, products, staff, cancellations, expenses, top performance, Sales by Order Type, Online Orders — Where the Money Arrived) is rebuilt for the chosen Nairobi calendar date from the saved orders and payments, instead of from the open business day (which can stay open for days). A sale is a PAID order dated by its bill's last non-voided payment, so unpaid orders are no longer counted as sales and a 23:50 order paid at 00:15 belongs to the day it was paid. Chart labels are exact dates, empty dates show KES 0, and the screens refresh every 10 s plus immediately on payment/order/cancellation events. **Permanent table Remove**: a removed table leaves All tables and the floor grid for good (no Restore), is refused while it has an open order or bill, and keeps its row so past bills still show its number; the ONLINE pseudo-table can no longer be changed from table management. **Staff accounts can be deleted permanently** (no sign-in, no Enable, PIN freed, history keeps the name; refused for yourself, an Owner as a manager, the last active Owner, or an open cashier shift). **Waitress**: offered beside Waiter when adding staff — a title on a WAITER with identical permissions. **The customer's phone prints on online bills and receipts**, between Customer and Deliver to (written 2026-09-22, released here). One migration — see below. |
| 0.9.1 | Everything in 0.9.0, plus a fix for staff being locked out. **0.9.0's Dashboard and Reports refreshed themselves every 10 s**; Reports fetches 8 sections each time, so a Reports screen left open made ~48 requests a minute and used up the server's general limit (600 requests per 15 minutes, shared by every screen on the PC) in about 12 minutes. Every request was then refused — the menu showed "can't load", and sign-out and sign-in failed too, with the sign-in screen wrongly saying **"Too many incorrect PINs"** although the PIN was right (installed 0.9.0, 2026-10-04 ~06:49). Now: both screens refresh **once a minute** (a payment, order or cancellation still refreshes them at once through the live connection); **sign-in, sign-out, the setup check and the health check are never counted against the general limit** (sign-in keeps its own wrong-PIN lockout); and the general limit answers with its own code and wait time (`TOO_MANY_REQUESTS`), so it can never again pose as the wrong-PIN lockout. **No schema change and no migration.** |

> **0.9.1 adds no migration.** Upgrading from 0.9.0 changes no schema and no data.
> Take the pre-install backup anyway, per section 4.

> **0.9.0 adds one database migration**
> (`20261004000000_user_delete_and_waitress`). It is additive only — two
> nullable columns, `User.deletedAt` and `User.staffTitle`, with no table
> rebuild — so the 26 integrity triggers (including `User_role_check_*`) are
> untouched. Both read as NULL ("not deleted", "no title") on every existing
> account. Rehearsed on a read-only snapshot of the live database (2026-10-04,
> 05:0x): 32 → 33 migrations, 26 triggers, `integrity_check` ok, no foreign-key
> issues, every table count and the KES 78,050 of payments unchanged.
>
> **BACK UP THE LIVE DATABASE IMMEDIATELY BEFORE INSTALLING 0.9.0.** The
> migration runs on first launch and rolling back to 0.8.0 needs that backup
> restored (section 5).

> **0.8.0 adds no migration.** It changes printed output only; no schema, no
> data, no rows touched. Rolling back to 0.7.1 needs only the 0.7.1
> installer. Take the pre-install backup anyway, per section 4.

> **0.7.1 adds no migration.** Upgrading from 0.7.0 changes no schema and no
> data: the only migration involved shipped in 0.7.0 and is already applied.
> Take a pre-install backup anyway, per section 4 — the rule does not bend for
> a release that looks safe.

> **0.6.0 adds one database migration**
> (`20260919140000_order_item_menu_item_nullable`). It is the first migration
> in this project that REBUILDS a table: SQLite cannot relax a column to
> nullable or change a foreign key's action in place. That is safe here
> specifically because `OrderItem` carries no triggers — the integrity guards
> live on Order, Bill, RestaurantTable, KitchenOrder, User, Payment,
> TableSession and the shortage tables, none of them this one — so the
> rebuild has nothing to silently drop, and its single index is recreated in
> the migration. Rehearsed against a copy of the live database before
> release: 35 order lines, 92 units, KES 44,050 of order value and all 26
> triggers came through identical, with `PRAGMA foreign_key_check` clean.
> Rolling back from it needs a database restore — see section 5, and take a
> backup immediately before installing.

> **0.5.0 adds one database migration**
> (`20260918090000_add_online_orders`). It is additive only —
> `ALTER TABLE ... ADD COLUMN` plus the ONLINE pseudo-table and the
> "Paid Online" payment method — and it replaces the two
> `TableSession_one_open_*` guards with versions scoped to `DINE_IN`, so the
> ONLINE pseudo-table can hold one open session per order. Rolling back from
> it needs a database restore — see section 5, and take a backup immediately
> before installing.

> **0.4.0 adds two database migrations** (`20260913090000_shortage_accountability`,
> `20260913140000_shortage_recovery`). Unlike 0.3.0, rolling back from it needs a
> database restore — see section 5, and take a backup immediately before installing.

## 2. Building a release

On the build PC (Windows, Node 20+, Rust):

1. `git status` must be clean and on the release commit/tag.
2. Close the installed POS if it runs from the build folder (it locks build output).
3. Stop any practice dev server (it locks Prisma's engine file).
4. Checks — all must pass:
   ```bash
   npm run typecheck
   npm run lint
   npm run test          # server unit + integration tests
   npm run test:e2e      # browser tests
   ```
5. Build the installer (from `apps/pos`):
   ```bash
   npm run tauri build -- --bundles nsis
   ```
   (The MSI/WiX bundler fails on the current build PC; NSIS is the installer
   used.) `scripts/build-desktop.mjs` starts from clean output — it deletes the
   old compiled server, the `tsbuildinfo` caches and the bundled resources in
   the cargo target — and **stops the build** if any compiled file in the bundle
   has no source file, so a deleted module can never ship.
6. The installer is written to
   `C:\Users\Poth\.cargo-targets\bit-bladi-pos\release\bundle\nsis\Bit Bladi POS_<version>_x64-setup.exe`.

## 3. Keeping previous installers

Every installer that goes to the restaurant is archived before the next build:

```
C:\Users\Poth\Bit Bladi Releases\<version>\
    Bit Bladi POS_<version>_x64-setup.exe
    SHA256SUMS.txt
    NOTES.txt        (when/where installed, what changed)
```

Never delete an archived installer that is, or was recently, installed.

**A build whose source commit no longer exists must never be shipped**, even
if it is archived and correctly named. Rename its folder to
`<version>-superseded-<YYYYMMDD>`, prepend a `*** SUPERSEDED - DO NOT
INSTALL ***` block to its `NOTES.txt` saying why and what replaces it, and
leave the installer itself untouched so its checksum still matches its
`SHA256SUMS.txt`. The plain `<version>` folder then belongs to the build that
can actually be traced to a tag. This happened once: `0.7.0` was built and
tagged on 2026-09-19, never installed, and its commit
(`c5fe35d2042321230725230 76bf426eb203b96e`) was later lost from the
repository; it is kept as `0.7.0-superseded-20260919`.

## 4. Installing at the restaurant (the safe procedure)

1. Close the POS properly (window close), confirm no `app.exe`/`node.exe` from
   `%LOCALAPPDATA%\Bit Bladi POS\` is running.
2. Back up `%APPDATA%\com.bitbladi.pos\bitbladi.db` and `secrets.json` to a
   dated `pre-install-backup-…` folder; check the copies' SHA-256 match.
3. Take a read-only snapshot (table counts, stock quantities).
4. Run the installer silently: `"Bit Bladi POS_<version>_x64-setup.exe" /S`.
5. Before launching, confirm the database file's hash is unchanged (the
   installer never touches it).
6. Start the POS; check `http://127.0.0.1:4317/api/v1/health` says `HEALTHY`
   and the version; compare the snapshot (only expected differences: new
   migrations, staff activity).
7. **Leftover files:** the NSIS installer overwrites files but never deletes
   ones the new version no longer ships (found installing 0.2.0: four old
   0.1.0 server files remained). Compare the installed
   `resources\server\apps\server\dist` with the build's copy in the cargo
   target folder, confirm nothing current references the extra files, and
   delete them with the POS closed. (Harmless when unreferenced, but they
   should not ship.)
8. **Shortcuts:** the taskbar pin, Start menu and Desktop shortcuts must all
   open `%LOCALAPPDATA%\Bit Bladi POS\app.exe`. Never pin or launch the
   `app.exe` in the cargo target folder: it uses the same live database, so
   nothing looks wrong, but staff then trade on whatever was built last —
   untested and uninstalled — and it locks the next build. (Until 2026-09-15
   the taskbar pin pointed at the build folder, which is how an uninstalled
   0.4.3 build ran at the restaurant.)

## 5. Rolling back

1. Close the POS (as above).
2. Install the previous version's archived installer with `/S`.
3. **Database:** migrations only move forward. If the newer version added
   migrations (0.2.0 adds two), the older app may not understand the upgraded
   database. Restore the `pre-install-backup-…` copy of `bitbladi.db` taken in
   step 2 of the install (see `docs/OPERATIONS.md` §4, "Restoring a backup").
   Anything recorded after that backup is lost — so roll back promptly, or
   prefer a fixed forward release.
4. Start the POS and verify as in section 4.

## 6. Code signing — not yet in place

The installer is **not code-signed**. Windows SmartScreen may show "Windows
protected your PC" when it is run by hand (the silent `/S` install used here is
not affected). Signing needs an **Authenticode code-signing certificate** from a
certificate authority (an OV or EV certificate; EV removes the SmartScreen
warning immediately). Once one is available:

- install it in the Windows certificate store of the build PC, and set
  `bundle.windows.certificateThumbprint` (plus `digestAlgorithm: "sha256"` and a
  `timestampUrl`) in `tauri.conf.json` — Tauri then signs `app.exe` and the
  installer during `tauri build`;
- confirm with `Get-AuthenticodeSignature "<installer>"` (Status `Valid`).

Until then, verify an installer by its SHA-256 against `SHA256SUMS.txt`.

## 7. Source control

The repository is on the build PC (`master`, releases on `release/v…`
branches, tagged `v…`). **There is no remote configured**, so the only copy of
the source is this PC's disk (inside OneDrive, which syncs files but is not a
version history for git). To add an off-site copy, create an empty **private**
repository (GitHub, GitLab or Azure DevOps), then on the build PC:

```bash
git remote add origin <the repository URL>
git push -u origin master
git push origin --tags
git push origin release/v0.2.0
```

Never commit `.env`, databases (`*.db`), `secrets.json`, backups or logs —
`.gitignore` excludes them.
