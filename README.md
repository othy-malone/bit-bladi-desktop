# Bit Bladi — بت بلدي

Restaurant POS + Kitchen + Cashier + Manager + Owner + Desktop/LAN management
system for Bit Bladi, a South Sudanese restaurant. A public website is
explicitly **not required** for this system — see "Public website — not
required" below. See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for the
full system design, database schema plan, and phased build-out.

## Status

**Phase 1 (Foundation) complete**: monorepo, database schema, authentication,
role-based access control, base UI kit, environment configuration.

**Phase 2 (Waiter POS) complete**: tables screen, menu browse/search, cart,
send order → creates the order and its Kitchen Order Ticket atomically, and
occupies the table. Verified end-to-end in a real browser, not just tests.

**Phase 3 (Kitchen) complete, then later superseded** — kitchen queue
screen with live updates over an authenticated, role-scoped WebSocket
(falls back to polling if the socket drops), preparing/ready transitions,
elapsed-ticket-age display, and a printer abstraction that honestly fails
(with a Retry Print action) until a kitchen printer is configured. As
originally written, "there's no real ESC/POS hardware in this environment"
— that's no longer true (see "Real printing" below: both network and
Windows/USB ESC/POS printing are now implemented and verified against a
physical Xprinter XP-80). More importantly, the kitchen *screen* described
here no longer exists: the 2026-09-03 product decision below (see
"Post-launch changes") removed the KITCHEN role/login entirely — the
kitchen now only ever receives a printed KOT, with no login and no screen
of its own. Any reference elsewhere in this file to a "kitchen display" or
"kitchen screen" describes this removed feature and should be read as
historical, not current.

**Phase 4 (Cashier) complete**: a `Bill` aggregates every unpaid order in a
table's session (so multiple rounds settle together), supports split/partial
payments across cash/M-Pesa/card with change calculation and idempotent
double-submit protection, and closes the table back to available once fully
paid. Receipts are generated per payment with both a PDF (always available)
and an honest-fail thermal print path mirroring the kitchen printer, plus
reprint tracking. Verified end-to-end in a real browser: full payment with
overpayment/change, a split cash+M-Pesa payment across two transactions,
and both receipts' PDF/print actions.

**Phase 5 (Manager) complete**: dashboard (today's sales/transactions/
cancellations/occupancy, payment breakdown, top-selling items), menu
management (categories, items, price changes, disable-not-delete), user
management (create/disable staff, with Managers blocked from touching Owner
accounts), a cancellation workflow (see "Post-launch changes" below for how
this evolved to manager-only), manager-authorized
discounts (percentage or fixed, capped at the order subtotal), business day
open/close with computed payment totals and a PDF report, four report views
(product/staff/payment/cancellation), and a paginated audit log viewer.

**Phase 6 (Public Website) — NOT REQUIRED / OUT OF SCOPE** (product scope
decision, 2026-09-08 — see "Public website — not required" below).
This section originally claimed `apps/web` was "now a real site" with
Home/Menu/About/Contact pages sharing the `/menu` and `/settings`
endpoints with the POS; that was false when written (corrected in the
2026-09-07 full-system audit, §26 — `apps/web` never existed in this
repo, only `apps/pos` and `apps/server` do) and is now moot regardless: a
public website is an explicit non-goal for this system, not a pending
gap. The public `/menu` and `/settings` endpoints this phase would have
used do exist server-side and remain genuinely public/unauthenticated —
harmless surface area, not something to remove — but no frontend for
them is planned.

**Phase 7 (Hardening) complete**, including Tauri packaging (Rust/Cargo
became available after this was originally written — see "Standalone
offline desktop build" below for how `apps/pos` now ships as a real,
self-contained Windows installer instead of a plain browser app):
- **Security**: a general API rate limiter (in addition to the existing
  strict login limiter) and a request body size cap were added; a full
  manual pass found no hardcoded secrets, no XSS/injection surface (Prisma
  everywhere, React's default escaping, no `dangerouslySetInnerHTML`), and
  confirmed every route file gates on `requireAuth` + the correct
  `requireRole` except the deliberately-public ones (`/menu`, `/settings`,
  `/auth/login`, `/auth/refresh`, `/auth/logout`, `/health`).
- **Performance**: the POS bundle is now route-level code-split
  (`React.lazy`) plus vendor-chunk-split (React/router, TanStack
  Query/Socket.IO, form libs each in their own cacheable chunk) — the
  eagerly-loaded app code dropped from 665 KB to 35 KB, with the rest
  loaded per-route on demand.
- **Testing**: pure calculation logic (order subtotal, discount math,
  payment split/change, the Manager-can't-touch-Owner permission rule) was
  extracted into `apps/server/src/domain/` with dedicated unit tests
  (§39) — these run in single-digit milliseconds versus the ~1s+ of the
  integration tests that exercise the same logic through the API. A
  Playwright E2E suite (`e2e/`) automates the real golden path — waiter
  sends an order, waiter prints the bill, cashier settles it, table becomes
  available again — across two real browser contexts against a dedicated,
  freshly-seeded database, so it's fully repeatable and independent of
  whatever state manual testing left behind. (Corrected 2026-09-07 audit:
  this originally described a three-context flow with a "kitchen marks it
  ready" step; no KITCHEN role, login, or screen has ever existed in this
  codebase — the kitchen only ever receives a printed KOT — so the test was
  actually broken until this pass rewrote it to match reality.)
- **Backup**: automatic, daily, integrity-checked backups made by the
  server itself, with an optional copy to a folder off the PC (Settings →
  Backups) — see `docs/OPERATIONS.md` §3. (The old `npm run db:backup`
  plain-copy script was removed on 2026-09-11.)

## Post-launch changes (2026-09-03)

Based on real usage feedback after Phase 7:

- **PIN login replaces email+password.** Staff sign in with a PIN — 4 to 6
  digits since 2026-09-11, 6 for owners and managers, easy PINs refused
  (see "Development logins" below and `docs/OPERATIONS.md` §8) — `User.passwordHash` became
  `User.pinHash`. Since bcrypt hashes can't be looked up by an indexed
  query, login compares the entered PIN against every active user
  (`apps/server/src/services/pinAuth.ts`); PIN uniqueness is enforced the
  same way at user create/update time. The login rate limit was tightened
  (20 → 10 attempts/15min) given a PIN's lower entropy.
- **Waiters can print a one-time pre-payment bill.** `POST
  /api/v1/tables/:id/bill/print` (`tableService.printBill`) marks
  `TableSession.billPrintedAt`/`billPrintedById` and streams the PDF in a
  single call, so a second attempt cleanly 409s instead of allowing a
  reprint — unlike the cashier's Receipt, which explicitly supports
  reprints. The bill shows the printing waiter's name and is explicitly
  not a payment receipt (no payment method, no receipt number).
- **Cancellation is manager-side only.** `ROLE_PERMISSIONS.REQUEST_CANCELLATION`
  dropped `CASHIER`/`WAITER`; only a Manager/Owner can cancel an order, and
  doing so cancels it immediately (create-and-auto-approve in one call,
  `cancellationService.requestCancellation`) rather than the old
  request → separate-approve workflow. The Cancellations page is now a
  history log rather than a pending queue, since nothing is left pending.

**Note on website imagery**: moot — see "Public website — not required"
directly below.

## Online ordering (2026-09-18)

One new order type beside dine-in, added as an extension of the existing
order/session/bill/payment machinery rather than a second one.

**Take away is deliberately NOT an order type.** The restaurant sells
takeaway food as ordinary menu items — "Take Away Chicken", "Take Away
Packaging" — added and priced through Menu Management like any other dish.
They already flow through the KOT, bill, receipt, stock deduction, payment
and reports exactly like every other item, so they need no order type, no
session rules and no report category of their own.

**The model.** `RestaurantTable.kind` is `DINE_IN | ONLINE`, and one
controlled pseudo-table — numbered `ONLINE` — carries the online orders. It
is hidden from the floor grid and from table management, it never becomes
`OCCUPIED`, and the dashboard's "tables occupied" figure ignores it. Because
it is an ordinary `RestaurantTable` row, `tableNumber` stayed non-null
everywhere: the KOT, bill and receipt print `Table: ONLINE` through exactly
the same document builder, and no printing code changed at all.

**One session per online order.** The one genuine rule change: the ONLINE
pseudo-table holds *many* open `TableSession` rows at once, one per order,
where a real table still holds one. That is what keeps two simultaneous
online orders separate orders with separate bills. The database enforces it
too — `20260918090000_add_online_orders` replaces the
`TableSession_one_open_*` guards with versions that apply to `DINE_IN` only.

**Routes.** `/online` lists the open online orders behind the tile,
`/online/new` starts one, `/online/:sessionId` is that order's screen (the
same component as a table's — see `useOrderTarget`), and
`/bills/session/:sessionId` is its bill. An online order is created by
sending its first order, exactly as a dine-in session is, so an abandoned
cart leaves no empty session behind. "Find by order #" now returns the
session id, so a cashier lands on the exact order, not the order type.

Customer name, phone, delivery address, rider and notes are all optional and
live on the session — a note on one order, not a customer system.

**Online money.** A new `ONLINE` payment method ("Paid Online") records a
sale the customer already paid for on a delivery platform. It is revenue —
it counts in the business day (`BusinessDay.onlineTotal`), the daily summary
and every sales report — but it is deliberately **not** one of the five
reconciliation rails in `domain/paymentRails.ts`. No cash reaches the
drawer, no M-Pesa message arrives, no card is swiped, so counting it would
report the cashier short by exactly the online total at shift close.
Expenses and withdrawals stay on the three drawer methods
(`DRAWER_PAYMENT_METHOD_CODES`).

> Superseded in part by **Online settlement (2026-09-19)** below: "Paid
> Online" is no longer one of the buttons a cashier picks while taking
> money, and it is now inside Total Revenue. Everything else in this
> section still holds.

Everything else is untouched and shared: KOT printing and routing, the bill
lock and manager-only reprint, stock deduction, shifts, discrepancies,
shortage accountability and refunds all treat an online order as the
ordinary sale it is. Manager → Reports gains a **Sales by Order Type** table
with exactly two rows, Dine-In and Online.

## Online settlement (2026-09-19)

The rule this section exists to state: **`ONLINE` says where the *order*
came from, not where the *money* went.** An online order the customer
settles at the counter is ordinary Cash, M-Pesa or Card money and belongs in
the ordinary Cash, M-Pesa and Card accounts. There is no separate financial
"Online" account.

**Three buttons on an online bill, five on a table bill.** `availableOptions`
in `BillPage.tsx` now picks a list rather than filtering one option out.
Online bills offer **Online Cash**, **Online M-Pesa** and **Online Card** —
ordinary `CASH`/`MPESA`/`CARD` payments carrying an `"Online ..."`
`Payment.channel`, exactly the way the three M-Pesa rails have always
worked. Dine-in keeps the five it has always had, and no "Online ..." option
ever appears on a table bill.

**"Paid Online" is a state, not a button.** It is money a delivery platform
already collected, so it is not something a cashier picks while taking
money. It has its own action on the online bill — *Mark as paid online* —
and every payment already recorded against it is untouched.

**A sixth reconciliation rail.** `MPESA_ONLINE` joins
`domain/paymentRails.ts`, with `CashierShift.mpesaOnlineCounted` to count it
(`20260919170000_shift_mpesa_online_counted`, one nullable column). Without
a rail of its own, `railForPayment` returned null for the `"Online M-Pesa"`
channel: the expected M-Pesa figure would have been short by that amount
while the cashier's statement included it, raising a false overage at every
close. The shift report gains a matching **Online M-Pesa** line on screen,
in the PDF and on the printed ticket, so the four M-Pesa lines still add up
to the M-Pesa inside Total Sales.

`SHIFT_COUNT_FIELD_BY_RAIL` in `packages/types/src/enums.ts` is now the one
place rail keys and counted columns are tied together, and `PaymentRail`'s
key type is derived from it — a rail added without a counted column no
longer compiles. It replaced four hand-kept copies of the same map, two of
which had already drifted.

**Total Revenue includes Paid Online.** `Cash + M-Pesa + Card + Paid Online`
— every completed payment. It previously stopped at the three drawer rails,
understating revenue by exactly the Paid Online figure. The server sums the
payment records rather than the displayed cards, and every payment has one
`methodCode` and lands in exactly one bucket, so an online order settled at
the counter is inside Cash/M-Pesa/Card and is never counted twice. Paid
Online keeps its own tile: it is revenue, but it is not money the restaurant
holds, so no expense or withdrawal is ever drawn against it.

## Delivery details on the printed bill and receipt (2026-09-22)

An online order's **customer name and delivery address now print**, directly
under the `Table:` line on both the bill and the receipt. Before this they
lived only on screen, so whoever carried the food out had nothing on paper.

A long address wraps onto its own indented lines rather than running off the
48-column ticket, and the same block appears on the thermal ticket, the
receipt PDF and the on-screen preview — it reuses the existing document rows
rather than adding a new kind, so all three renderers got it for free.

Either field prints only when the order has it. **Dine-in is untouched**:
the block is keyed off the table being the ONLINE one, so a table bill can
never grow a "Deliver to:" line however those columns were filled in.

The **KOT deliberately carries none of this** (product decision) — it has no
prices, totals or payment either. The kitchen cooks from the items and the
kitchen note; the bill and the receipt are what travel with the food.

## Menu ↔ stock linking (2026-09-12)

Selling a dish has deducted stock since 2026-09-10 and cancelling has put
it back (`inventoryService.applySaleDeduction` / `reverseSaleDeduction`).
What was missing was any way to know whether a given dish was *actually*
tracked, and any way to undo the duplicate stock items a busy kitchen
accumulates.

- **A dish's link now has a status, not just a row count.** `TRACKED`,
  `NOT_LINKED`, or `BROKEN` on `ManagedMenuItemDto.stockLinkStatus`, shown
  as a badge on each Menu Management card. `BROKEN` is the one that
  mattered: a recipe line pointing at a *deactivated* stock item looks
  exactly like a working link on every screen and deducts nothing, because
  `applySaleDeduction` skips inactive items so a stale link can never fail
  a sale. Counting recipe rows cannot tell the two apart.
- **Deactivating a stock item a recipe still uses is refused**, naming the
  dishes that would silently stop tracking. That is how a `BROKEN` link got
  created in the first place.
- **Duplicate stock names are refused case- and space-insensitively.** The
  database's own `@unique` on `InventoryItem.name` is exact, which is how
  "Rice" and "rice" both came to exist with half the count each.
- **Existing duplicates merge** — `POST /inventory/items/:id/merge` with
  `{ intoId }`, and a "Merge into..." control on each Stock row. Quantities
  add, recipe lines re-point at the survivor (a line the dish already has
  is dropped rather than deducting twice), the history moves across, and
  the duplicate is left deactivated at zero with its name intact so old
  reports still read correctly. Units must match; there is no safe
  automatic conversion from bottles to kg. Nothing is ever deleted.
- **A stock item's name and unit are editable** from the Stock row
  ("Rename / change unit"), because how something was first entered often
  isn't how the kitchen actually prepares it — Kisra went in as flour by
  the kg and is sold as pieces. The quantity on hand is deliberately **not**
  converted: only the kitchen knows how many pieces a sack of flour makes,
  so the number is left exactly as it was, the warning says so, and the
  correction is the ordinary Record movement → Adjustment. Recipe amounts
  are likewise left alone and re-read in the new unit, which the recipe
  editor now shows next to every line. Nothing about any dish's quantities
  is hard-coded anywhere — `quantityPerSale` is any positive number,
  fractional included, set and re-set by the manager on Menu Management.
- **`node scripts/inventory-audit.mjs [db]`** reports the whole picture for
  any database, read-only: every dish's status and what it deducts, dishes
  that can't be sold because their stock is at zero, duplicate names still
  worth merging, stock stranded on deactivated items, and whether every
  cancelled order returned exactly what it took. Point it at the installed
  app's database (`%APPDATA%\com.bitbladi.pos\bitbladi.db`) to check the
  real restaurant without putting a test order through the live POS.

Covered by `apps/server/test/menuStockCoverage.test.ts`, alongside the
existing `stockDeduction.test.ts` and `outOfStock.test.ts`.

## Public website — not required

**This system does not need a public website, and building one is
explicitly out of scope** (product scope decision, 2026-09-08). This is
a deliberate non-goal, not a gap to fill:

- `apps/web` — not required, not planned
- Public restaurant/menu/ordering website — not required
- SEO — not required
- Public customer registration, contact/enquiry forms, online
  reservations, marketing pages — not required

Bit Bladi is a **Restaurant POS + Kitchen + Cashier + Manager + Owner +
Desktop/LAN management system**. Every reference elsewhere in this file to
"Phase 6," `apps/web`, or website imagery describes this deliberately
out-of-scope, never-built feature — read those sections as historical
context (what an earlier phase plan once described), not as a pending
task. The public `/menu` and `/settings` API endpoints remain genuinely
public/unauthenticated (harmless, and not worth removing), but nothing
consumes them and nothing needs to.

## Known environment gaps

- **No Docker / local Postgres** — local dev runs on SQLite instead (see
  "Switching to Postgres" below). Install Docker (or a native Postgres)
  when it's time to move toward production.
- ~~Two redundant backup mechanisms~~ — resolved 2026-09-11 (production
  hardening L4): the legacy `scripts/backup-db.mjs` plain-copy script was
  removed. `apps/server/src/services/backupService.ts` (`VACUUM INTO`,
  integrity-checked, scheduled daily, optional off-PC copy, every run on
  record) is the one backup implementation.
- ~~`apps/web` (the public website) does not exist~~ — not a gap, see
  "Public website — not required" above. Listed here only because an
  earlier audit pass first flagged it as a gap before the scope decision
  that made it moot.

(Git and Rust/Cargo were missing when this section was first written —
both are available now: the repo is under version control, and
`apps/pos` packages as a real Tauri desktop app, see below.)

## Standalone offline desktop build

`npm run tauri build` (from `apps/pos`) produces a Windows installer where
**the server ships inside the app** — not a separate thing you run
yourself. Concretely:

- The installer bundles a portable Node.js runtime plus the built server
  (Express, Prisma, SQLite and all) as a Tauri sidecar
  (`apps/pos/src-tauri/src/lib.rs` spawns it on startup and kills it on
  exit).
- Each install gets its **own** SQLite database and JWT secrets, created
  the first time the app runs, in that Windows user's app-data folder —
  never anything shared with wherever it was built or with any other
  install. Two people installing on two different computers never
  collide, and neither needs internet access.
- The very first launch (empty database) seeds the menu/tables/payment
  methods with starter data and shows a **Set up this POS** screen, where
  the Owner creates their own account and chooses a 6-digit PIN — nothing
  is generated, logged or written to a file, and there is no hardcoded/demo
  credential in the installer (`apps/server/src/bootstrap/firstRunSeed.ts`,
  `firstOwner.ts`). Installs from before 2026-09-11 wrote a plain-text
  `FIRST-RUN-OWNER-PIN.txt`; it is retired automatically at startup
  (`legacyPinFile.ts`).
- The embedded server binds `127.0.0.1` only (`HOST` in
  `apps/server/src/standalone.ts`) — it is not reachable from any other
  computer on the network, by design, unlike the LAN deployment below.

To build it:

```bash
node scripts/fetch-node-sidecar.mjs   # one-time: downloads the sidecar Node runtime (not committed to git)
cd apps/pos
npm run tauri build
```

This runs `scripts/build-desktop.mjs` first (traces the server's actual
runtime file graph with `@vercel/nft` into
`apps/pos/src-tauri/resources/server` — see that script's comments for why
a plain `npm install` there doesn't work for an npm-workspaces monorepo),
then builds `apps/pos` itself with `VITE_API_URL` pointed at the embedded
server (`.env.tauri`, `vite build --mode tauri`) instead of the shared
`.env`'s LAN address. The installer lands under
`apps/pos/src-tauri/target/release/bundle/`.

`npm run tauri dev` still uses the ordinary LAN dev flow (`npm run dev`,
a separately-running server on port 4000) — the embedded-sidecar path only
applies to a real `tauri build`, since dev mode needs neither an installer
nor an isolated per-install database.

## Stack

- **apps/server** — Express + TypeScript API, Prisma ORM, Socket.IO
- **apps/pos** — React + TypeScript + Vite (staff-facing; packages as a real Windows desktop app via Tauri — see "Standalone offline desktop build" — and also still runs as an ordinary browser app for LAN deployment, see below)
- **apps/web** — does not exist, and is not required (see "Public website — not required" above)
- **packages/types**, **packages/validation**, **packages/ui**, **packages/config** — shared contracts/UI

## Prerequisites

- Node.js 20+
- npm (this repo uses npm workspaces — not pnpm/yarn)

No Docker or Postgres install is required for local development — the
project runs on SQLite out of the box. See "Switching to Postgres" below for
production.

## Getting started

```bash
npm install

# Copy the example env and fill in real JWT secrets:
cp .env.example .env
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
# paste the output into JWT_ACCESS_SECRET and JWT_REFRESH_SECRET in .env

npm run db:migrate   # creates prisma/dev.db and applies the schema
npm run db:seed      # seeds dev users, tables, menu, payment methods

npm run dev           # starts server (4000) and pos (5173) together
# or individually:
npm run dev:server
npm run dev:pos
```

### Development logins

Staff sign in with a PIN, not a password — tap it on the PIN pad (or
type it) and press **Sign in**. Seeded by `npm run db:seed` (see
`prisma/seed.ts`) — **development only, never reuse these PINs anywhere
near production**:

| Role    | Name          | PIN    |
|---------|---------------|--------|
| Owner   | Owner Akol    | 418263 |
| Manager | Manager Deng  | 527194 |
| Cashier | Cashier Nyibol| 3790   |
| Waiter  | Waiter Mary   | 4862   |

PINs are 4–6 digits (6 for owners/managers) and must pass the PIN policy
in `packages/validation/src/pin.ts` — a weak PIN still signs in, but that
session can only choose a new PIN. PINs are bcrypt-hashed and looked up by
comparing against every active user (`apps/server/src/services/pinAuth.ts`)
since a hash can't be indexed — fine at restaurant staff scale. A PIN a
manager sets (new account or reset) is a starting PIN: that person must
choose their own at their next sign-in.

## Commands

```bash
npm run dev          # run server + pos + web together
npm run build        # build all workspaces
npm run test         # run all workspace unit/integration test suites
npm run test:e2e     # run the Playwright golden-path suite (see below)
npm run lint         # lint all workspaces
npm run typecheck    # typecheck all workspaces
npm run db:migrate   # apply Prisma migrations (dev)
npm run db:seed      # seed development data
npm run db:studio    # open Prisma Studio to browse the local database

node scripts/inventory-audit.mjs [db]   # menu ↔ stock coverage report (read-only)
```

Operations (backups, restore, moving to a new PC, logs): `docs/OPERATIONS.md`.
Releases (versioning, building, rollback, signing): `docs/RELEASE.md`.

## End-to-end tests

`e2e/` is a Playwright suite that drives the real app in a real browser —
not mocked — across three simulated staff terminals (waiter, kitchen,
cashier) to exercise the exact golden path from the master brief. It's
kept separate from `npm run test` because it's slow and spins up its own
server + POS dev instances against a dedicated, disposable
`prisma/e2e.db` (freshly reset and reseeded on every run, so it never
depends on whatever state manual testing left in `prisma/dev.db`).

```bash
npx playwright install chromium   # one-time browser download
npm run test:e2e
```

## Switching to Postgres (production)

Local dev defaults to SQLite because SQLite has no enum type — every
status/role column in `prisma/schema.prisma` is a `String` with the allowed
values documented in a comment, enforced by the shared types in
`packages/types` and the Zod schemas in `packages/validation`. To move to
Postgres:

1. Run Postgres (e.g. `docker compose up -d`, which starts the instance
   defined in `docker-compose.yml`).
2. In `prisma/schema.prisma`, change the datasource `provider` from
   `"sqlite"` to `"postgresql"`. Converting the documented `String` enum
   fields to real Prisma `enum` types is **optional hardening, not
   required** — see "Actually verified against Postgres" below.
3. Update `DATABASE_URL` in `.env` to the Postgres connection string.
4. **The existing migration history in `prisma/migrations/` is SQLite-only
   SQL** (`PRAGMA`, `RedefineTables`) **and cannot run against Postgres —
   `prisma migrate deploy` will fail.** Use `npx prisma db push
   --schema=prisma/schema.prisma` against the fresh Postgres database
   instead (confirmed below); it applies the current schema directly
   without needing per-database migration files. Generating a real
   Postgres-native migration history from scratch (`prisma migrate dev`)
   is a reasonable follow-up once Postgres is the actual target, but isn't
   required to run correctly today.

### Actually verified against Postgres (2026-09-07/08, § Phase 16 gap-rectification)

This was previously an untested assumption — this pass actually did it: a
temporary local Postgres 14 instance (portable binaries, no system
install), `prisma db push` against it (succeeded with zero schema errors —
every column type in this schema is already Postgres-compatible as-is),
then the real test suite — auth, order creation (incl. idempotency and
concurrent-request replay), kitchen, billing/payments (incl. two cashiers
racing to settle the same bill), cancellation (incl. two managers racing
to cancel the same order), and shift open/close — run against it for
real. **102/102 passed.**

This surfaced one genuine, previously-invisible bug, now fixed: every
`{ isolationLevel: "Serializable" }` transaction in this codebase
(`orderService`, `paymentService`, `cancellationService`,
`businessDayService`, `shiftService`) is a no-op on SQLite (single-writer,
nothing to conflict with) but a *real* isolation level on Postgres — and a
genuine conflict there makes the losing transaction fail with Postgres's
documented serialization-failure error (Prisma code `P2034`), which
**nothing was catching**. On SQLite this path never fires, so it was
invisible in all local/dev testing; on real Postgres, the losing side of
any of these races returned a raw 500 instead of the correct outcome
(join the table session that now exists, see the bill that's now PAID,
etc.). Fixed with `apps/server/src/lib/serializableRetry.ts` — a small
wrapper that retries a Serializable transaction on `P2034`, which is the
standard, Prisma-documented way to use this isolation level; the retried
transaction naturally re-reads the winner's committed state and produces
the correct outcome. Verified fixed by the same 102 tests above.

**Not verified**: the enum-hardening conversion (optional, see step 2
above); a real Postgres-native migration history generated via `prisma
migrate dev` (this pass used `db push`, which is sufficient for a fresh
database but isn't how you'd evolve an existing production one over time);
LAN deployment specifically with Postgres as the concurrent-multi-terminal
backing store (verified: the schema and every service work correctly
against Postgres, including the concurrency paths multi-terminal use would
exercise; not separately verified: running the actual LAN topology with
multiple real terminal processes against one Postgres instance).

## LAN deployment (restaurant server)

The system is LAN-first by design (§31): the POS must keep working with no
internet connection at all — there is no public website that would need
internet-reachability (see "Public website — not required" above), so a
fully offline LAN deployment is a complete, first-class setup, not a
degraded one.

1. On the restaurant's server machine (a small PC on the same network as
   the POS terminals), install Node.js 20+, clone the repo, and run through
   "Getting started" above — including switching to Postgres per that
   section if this is a real deployment rather than a single-terminal
   setup.
2. Build for production and run it, not `npm run dev`:
   ```bash
   npm run build
   npm run start -w apps/server
   ```
   (`start` runs via `tsx`, not the compiled `dist/server.js` directly —
   `apps/server`'s own code is compiled by `npm run build`, but
   `packages/types`/`packages/validation` are developed as raw TypeScript
   with no build step of their own for the normal dev workflow, which a
   plain `node dist/server.js` can't resolve. `tsx` handles that the same
   way `npm run dev` already does.)
   Run this under a process manager that restarts it on crash/reboot —
   `pm2` (`pm2 start "npm run start -w apps/server" --name bitbladi`) on
   any OS, or a native Windows Service / systemd unit.
3. Find the server machine's LAN IP (`ipconfig` / `ip addr`) and set
   `VITE_API_URL` in `.env` to `http://<that-ip>:4000/api/v1` before
   building `apps/pos`, so POS terminals on other devices can reach it.
4. Serve the built `apps/pos/dist` (a static site) from any LAN-reachable
   web server, and open that URL on each staff terminal's browser. There is
   no separate kitchen terminal/display to set up — the kitchen only ever
   receives a printed KOT (see the Phase 3 correction above). (This LAN
   build is separate from the standalone Tauri installer above, which
   embeds its own server instead of talking to one over the network — use
   LAN mode when you actually want multiple terminals sharing one server,
   use the Tauri installer for a single self-contained computer.)
5. Backups need no scheduling: the server makes a verified backup daily by
   itself (and at every business-day close) — set an off-machine folder in
   Settings → Backups. On Postgres, use `pg_dump` instead (the built-in
   backups are SQLite-only). See `docs/OPERATIONS.md`.
6. There is no public website to deploy (see "Public website — not
   required" above) — the LAN server above is the whole deployment.

## Project structure

See `docs/ARCHITECTURE.md` §11 for the full folder-structure rationale.
