# Bit Bladi POS

[![CI](https://github.com/othy-malone/bit-bladi-desktop/actions/workflows/ci.yml/badge.svg)](https://github.com/othy-malone/bit-bladi-desktop/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/othy-malone/bit-bladi-desktop)](https://github.com/othy-malone/bit-bladi-desktop/releases/latest)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6)
![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20LAN-informational)

An offline-first point-of-sale system built for, and running in, **Bit Bladi**, a
South Sudanese restaurant. It covers the whole service loop: waiters take orders at
the table, the kitchen gets a printed ticket, cashiers settle split payments in cash,
M-Pesa or card, and managers close the day with reconciled reports and stock.

It ships two ways from one codebase:

- **Standalone Windows app**: a Tauri installer with the API server, Node runtime
  and SQLite database embedded. It needs no internet, no IT setup, and nothing
  installed besides the app.
- **LAN deployment**: one server (Postgres or SQLite) with any number of browser
  terminals on the restaurant network.

![Manager dashboard with live sales and payment balances](docs/screenshots/05-dashboard.png)

## Screenshots

All screenshots use the development seed data (demo staff, menu and orders), not real sales.

| | |
|---|---|
| ![PIN sign-in](docs/screenshots/01-sign-in.jpg) | ![Table map](docs/screenshots/02-tables.png) |
| **PIN sign-in.** Staff sign in with a personal PIN on a touch-friendly pad. | **Table map.** Waiters see which tables are free or occupied at a glance. |
| ![Taking an order](docs/screenshots/03-order.png) | ![Settling a bill](docs/screenshots/04-bill.png) |
| **Taking an order.** Menu by category with search, a live cart and per-item notes. Sending creates the order and prints the kitchen ticket. | **Settling a bill.** Every order in the table's session on one bill, paid by cash, M-Pesa, card or a split. |
| ![Daily reports](docs/screenshots/06-reports.png) | |
| **Reports.** Sales, top sellers, staff performance and payment breakdown for any date. | |

## Highlights

| Area | What it does |
|---|---|
| **Ordering** | Table map, menu search, cart, and dine-in or online orders. Sending an order creates the order and its kitchen ticket (KOT) in a single transaction. |
| **Printing** | ESC/POS printing over the network or Windows/USB, tested on real Xprinter XP-80 hardware. Kitchen and receipt printers can be routed separately. When a print fails, the app says so and offers a retry instead of silently dropping it. |
| **Payments** | Bills cover every order in a table session. Supports split and partial payments across cash, M-Pesa and card, works out change, and blocks double submits so a payment is never taken twice. Receipts print or download as PDF. |
| **Inventory** | Recipes link menu items to stock, so stock is deducted automatically and shortages are traced to the staff responsible. Items that are out of stock can't be sold. |
| **Management** | Dashboard, menu and price management, staff accounts, discounts that need a manager, cancellations, expenses, shifts, opening and closing the business day, sales history, and a paginated audit log. |
| **Security** | PIN sign-in with a strength policy and temporary PINs that must be changed on first use, bcrypt hashing, short-lived JWTs that refresh, role-based access on every route, rate limiting, request size limits, and logs that hide secrets. |
| **Operations** | Automatic verified daily backups to an off-machine folder, a documented restore procedure, and each install generates its own secrets the first time it starts. |

## Architecture

```mermaid
flowchart LR
    subgraph Desktop["Windows app (Tauri)"]
        UI["apps/pos<br/>React + Vite"]
        SC["apps/server sidecar<br/>Express + Prisma"]
        DB[("SQLite<br/>per-install")]
        UI -- "REST + Socket.IO<br/>127.0.0.1" --> SC --> DB
    end
    SC -- "ESC/POS" --> KP["Kitchen printer"]
    SC -- "ESC/POS" --> RP["Receipt printer"]
```

```
apps/
  server/        Express API, Prisma, Socket.IO, printing, backups (Vitest suite)
  pos/           React staff app, and src-tauri/ for the Rust desktop shell
packages/
  types/         Shared domain types and the role permission matrix
  validation/    Zod schemas shared by client and server
  ui/            Shared UI kit
  config/        Shared ESLint / TS config
prisma/          Schema, 34 migrations, development seed
e2e/             Playwright golden-path tests across multiple terminals
docs/            Architecture, operations runbook, release process, engineering log
```

Key decisions:

- **One schema, one set of validators.** Zod schemas in `packages/validation`
  are used by both the API and the forms, so client and server can't disagree
  about what valid data is.
- **Offline is the default.** The server binds to loopback inside the
  desktop app. Nothing depends on the internet: printing, backups and reports
  all run on-site.
- **Money rules live in the database.** One bill per session, idempotent
  payments, and stock deduction run inside database transactions, not as
  checks in the UI.
- **Each install is isolated.** Database, JWT secrets and the owner's account
  are created on first launch in the user's app-data folder, so the installer
  contains no credentials.

The full design is in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md). The history
of decisions and changes is in [`docs/ENGINEERING-LOG.md`](docs/ENGINEERING-LOG.md).

## Tech stack

**Frontend** React 18, TypeScript, Vite, Tailwind CSS, TanStack Query, React Hook Form, Recharts ·
**Backend** Node.js, Express, Prisma, Socket.IO, Zod, Pino, Helmet, PDFKit, ESC/POS ·
**Desktop** Tauri 2 (Rust) with an embedded Node sidecar ·
**Data** SQLite (embedded) / PostgreSQL (LAN) ·
**Quality** Vitest, Playwright, ESLint, strict TypeScript, GitHub Actions

## Getting started

Requires Node.js 20+ and npm (the repo uses npm workspaces). No Docker or
database server is needed for development.

```bash
npm install
cp .env.example .env          # then set JWT_ACCESS_SECRET / JWT_REFRESH_SECRET:
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"

npm run db:migrate            # create prisma/dev.db
npm run db:seed               # dev staff, tables, menu, payment methods
npm run dev                   # API on :4000, POS on :5173
```

The seed prints development-only PINs for each role. Production installs never
use them: the owner creates their own account on first launch.

| Command | Purpose |
|---|---|
| `npm test` | API integration and unit tests (Vitest) |
| `npm run test:e2e` | Playwright golden path (run `npx playwright install chromium` once first) |
| `npm run lint` / `npm run typecheck` | Lint and typecheck every workspace |
| `npm run build` | Production build of every workspace |
| `cd apps/pos && npm run tauri build` | Windows installer (run `node scripts/fetch-node-sidecar.mjs` once first) |

## Releases

The current Windows installer is attached to the
[latest release](https://github.com/othy-malone/bit-bladi-desktop/releases/latest), and
every release lists its installer's SHA-256 checksum. Versioning, the build checklist and rollback are documented in
[`docs/RELEASE.md`](docs/RELEASE.md). For backups, restores and moving to a new PC,
see [`docs/OPERATIONS.md`](docs/OPERATIONS.md).
