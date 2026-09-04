# Bit Bladi — بت بلدي

Restaurant POS and public website for Bit Bladi, a South Sudanese restaurant.
See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for the full system design,
database schema plan, and phased build-out.

## Status

**Phase 1 (Foundation) complete**: monorepo, database schema, authentication,
role-based access control, base UI kit, environment configuration.

**Phase 2 (Waiter POS) complete**: tables screen, menu browse/search, cart,
send order → creates the order and its Kitchen Order Ticket atomically, and
occupies the table. Verified end-to-end in a real browser, not just tests.

**Phase 3 (Kitchen) complete**: kitchen queue screen with live updates over
an authenticated, role-scoped WebSocket (falls back to polling if the
socket drops), preparing/ready transitions, elapsed-ticket-age display, and
a printer abstraction that honestly fails (with a Retry Print action) until
a kitchen printer is configured — there's no real ESC/POS hardware in this
environment, so this is the seam where that plugs in later. Verified
end-to-end across two real browser tabs (waiter sends an order, it appears
on the kitchen screen instantly with no manual refresh).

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

**Phase 6 (Public Website) complete**: `apps/web` is now a real site —
Home (hero with generated food photography, brand tagline), Menu (live
from the same `/menu` endpoint the POS uses — categories/prices always
match), About, and Contact (phone/address/hours/socials from a new public
`/settings` endpoint, plus an embedded OpenStreetMap view). Visually and
architecturally separate from the POS (§46) — its own nav, its own layout,
sharing only brand tokens and the `Button` primitive. Verified in a real
browser across all four pages with live backend data.

**Phase 7 (Hardening) complete** except Tauri packaging (blocked — see
"Known environment gaps" below):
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
  Playwright E2E suite (`e2e/`) now automates the exact golden path from
  §39 — waiter sends an order, kitchen marks it ready, cashier settles the
  bill, table becomes available again — across three real browser
  contexts against a dedicated, freshly-seeded database, so it's fully
  repeatable and independent of whatever state manual testing left behind.
- **Backup**: `npm run db:backup` copies the SQLite file with a timestamp
  and prunes anything older than the last 30 (see the script's own comment
  for why this is a plain-copy backup and when it's safe to run it).

## Post-launch changes (2026-09-03)

Based on real usage feedback after Phase 7:

- **PIN login replaces email+password.** Staff sign in with a 4-digit PIN
  (see "Development logins" below) — `User.passwordHash` became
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

**Note on website imagery**: `apps/web/src/assets/hero.jpg` and
`menu-header.jpg` are AI-generated placeholder photography, not real
photos of Bit Bladi — swap them for real restaurant/food photography
before this site goes live.

## Known environment gaps

This dev machine is missing three tools that block specific pieces of
work — none of these are code problems, they're things to resolve on
whatever machine picks this project up next:

- **Git is not installed at all** — this project has never been under
  version control. Install Git, then `git init`, add a first commit, and
  treat that as priority zero before any further changes — six phases of
  work currently exist with no history and no rollback safety net.
- **No Rust/Cargo toolchain** — blocks packaging `apps/pos` as a Tauri
  desktop app (§4). It runs fine as an ordinary browser app over the LAN
  in the meantime. Once Rust is installed, follow the
  [Tauri prerequisites guide](https://v2.tauri.app/start/prerequisites/)
  and `npm create tauri-app` inside `apps/pos`.
- **No Docker / local Postgres** — local dev runs on SQLite instead (see
  "Switching to Postgres" below). Install Docker (or a native Postgres)
  when it's time to move toward production.

## Stack

- **apps/server** — Express + TypeScript API, Prisma ORM, Socket.IO
- **apps/pos** — React + TypeScript + Vite (staff-facing; runs as a browser app for now — Tauri desktop packaging is blocked on this machine, see "Known environment gaps")
- **apps/web** — React + TypeScript + Vite (public site)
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

npm run dev           # starts server (4000), pos (5173), web (5174) together
# or individually:
npm run dev:server
npm run dev:pos
npm run dev:web
```

### Development logins

Staff sign in with a 4-digit PIN, not a password — tap the PIN pad on the
login screen. Seeded by `npm run db:seed` (see `prisma/seed.ts`) —
**development only, never reuse these PINs anywhere near production**:

| Role    | Name          | PIN  |
|---------|---------------|------|
| Owner   | Owner Akol    | 1111 |
| Manager | Manager Deng  | 2222 |
| Cashier | Cashier Nyibol| 3333 |
| Waiter  | Waiter Mary   | 4444 |

PINs are bcrypt-hashed and looked up by comparing against every active
user (see `apps/server/src/services/pinAuth.ts`) since a hash can't be
indexed — fine at restaurant staff scale, and how most PIN-based POS
systems work. A manager can reset a staff member's PIN from Users, and
must tell them the new one — there's no "forgot PIN" flow.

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
npm run db:backup    # copy the SQLite file into backups/ with a timestamp
```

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
   `"sqlite"` to `"postgresql"`, and convert the documented `String` enum
   fields back to real Prisma `enum` types so Postgres enforces them
   natively.
3. Update `DATABASE_URL` in `.env` to the Postgres connection string.
4. Run `npm run db:migrate` to generate a fresh Postgres-native migration.

## LAN deployment (restaurant server)

The system is LAN-first by design (§31): the POS must keep working with
no internet connection, since only the public website needs to be
internet-reachable.

1. On the restaurant's server machine (a small PC on the same network as
   the POS terminals/kitchen display), install Node.js 20+, clone the
   repo, and run through "Getting started" above — including switching to
   Postgres per that section if this is a real deployment rather than a
   single-terminal setup.
2. Build for production and run the compiled server, not `npm run dev`:
   ```bash
   npm run build
   node --env-file=.env apps/server/dist/server.js
   ```
   Run this under a process manager that restarts it on crash/reboot —
   `pm2` (`pm2 start apps/server/dist/server.js --name bitbladi`) on any
   OS, or a native Windows Service / systemd unit.
3. Find the server machine's LAN IP (`ipconfig` / `ip addr`) and set
   `VITE_API_URL` in `.env` to `http://<that-ip>:4000/api/v1` before
   building `apps/pos`, so POS terminals on other devices can reach it.
4. Serve the built `apps/pos/dist` (a static site) from any LAN-reachable
   web server, or open `apps/pos/dist/index.html` directly on each
   terminal once Tauri packaging is available (see "Known environment
   gaps"). The kitchen display is just a browser tab pointed at the same
   URL, per the Phase 3 design decision.
5. Schedule `npm run db:backup` (cron / Windows Task Scheduler) for
   after business-day close — see the script's own comment on why it
   shouldn't run mid-shift.
6. The public website (`apps/web`) is the one piece that should actually
   be internet-reachable — deploy its build output to any static host,
   separately from the LAN server, since it only ever calls the public
   `/menu` and `/settings` endpoints.

## Project structure

See `docs/ARCHITECTURE.md` §11 for the full folder-structure rationale.
