# BIT BLADI — بت بلدي — Architecture

Status: **Confirmed — ready for Phase 1 implementation.**

Locked decisions: currency **KES**, password hashing **bcrypt**, kitchen display **browser kiosk tab** (not Tauri-wrapped).

> **Superseded, 2026-09-08**: this document is the original pre-build
> plan and is kept as historical context. Two of the decisions above no
> longer hold: (1) `apps/web` / the "PUBLIC WEBSITE" half of the
> architecture below is **not required and explicitly out of scope** —
> see the [engineering log](ENGINEERING-LOG.md#public-website--not-required); this
> repo only contains `apps/pos` and `apps/server`. (2) The "kitchen
> display browser kiosk tab" was removed by a 2026-09-03 product
> decision — there is no KITCHEN role, login, or screen; the kitchen only
> ever receives a printed KOT. Everything else below (POS-side
> architecture, database schema plan, auth, RBAC) still reflects the
> real system.

---

## 1. System Architecture

```
                         BIT BLADI SYSTEM
                                |
                +---------------+---------------+
                |                               |
         PUBLIC WEBSITE                     POS SYSTEM
       (apps/web, customer-facing)   (apps/pos, staff-facing, Tauri)
                |                               |
                +---------------+---------------+
                                |
                          BACKEND API
                        (apps/server, Express)
                                |
                    +-----------+-----------+
                    |                       |
              REST + Zod validation   WebSocket (Socket.IO)
                    |                       |
                                |
                          PostgreSQL (Prisma)
                                |
              +---------+-------+--------+---------+
              |         |       |        |         |
           Orders    Menu    Users   Payments   Audit Log
              |
        +-----+------+
        |            |
      KOT        Receipts
        |            |
  Kitchen Printer  Receipt Printer
```

**Single source of truth**: one Postgres instance on the restaurant's local server. No per-workstation databases. Website and POS both read menu/settings from the same API; POS additionally owns orders/payments/tables which the website never touches directly.

The server is designed to run **on-premise on the restaurant LAN**, with internet fully optional. Cloud sync/backup is a future add-on (append-only export job), not a dependency of daily operation.

---

## 2. Application Architecture (Monorepo)

- **apps/server** — Express + TypeScript API. Layered: `routes → controllers → services → repositories → prisma`. Owns all business rules, validation, RBAC enforcement, WebSocket event emission, printer orchestration.
- **apps/pos** — React + TypeScript + Vite, wrapped in Tauri for desktop packaging. Role-aware shell that renders different screens (Waiter / Kitchen / Cashier / Manager) based on the logged-in user's role. Talks to the server over LAN via REST + WebSocket.
- **apps/web** — React + TypeScript + Vite, statically built, deployed independently (can be public internet-facing since it has zero POS logic). Reads menu/settings via a small public/read-only subset of the API.
- **packages/types** — Shared TypeScript types/DTOs (Order, MenuItem, User, enums for statuses) used by server + pos + web so the shapes never drift.
- **packages/validation** — Shared Zod schemas (request bodies), reused on both client (react-hook-form resolver) and server (middleware), so validation rules are defined once.
- **packages/ui** — Shared primitives only where POS and web genuinely share visual language (Button, Badge, layout tokens) — kept intentionally small since section 46 requires POS and website to *not* look alike.
- **packages/config** — Shared eslint/tsconfig/tailwind base config.

Why a monorepo with npm workspaces (not Nx/Turborepo initially): three apps + four small packages is a small enough graph that npm workspaces + `tsc --build` project references cover it without adding a build-system dependency. Revisit if build times become painful.

---

## 3. Database ERD (entity-level)

```
users ──< role (enum) 
users ──< audit_logs
users ──< sessions (login handled via JWT, refresh token row for revocation)

restaurant_settings (singleton row: name, phone, hours, address, social links)

tables ──< table_sessions ──< orders
tables: id, number, capacity, status, notes

categories ──< menu_items ──< menu_item_modifiers >── modifiers
menu_items ──< order_items

orders ──< order_items ──< order_item_modifiers
orders ──< kitchen_orders ──< kitchen_order_items
orders ──< cancellation_requests
orders ──< discounts (applied per order)
orders >── business_days
orders >── table_sessions
orders >── users (waiter), users (cashier, nullable until settled)

bills ──< bill_orders >── orders   (one bill can cover several orders from one table_session)
bills ──< payments >── payment_methods (CASH | MPESA | CARD, extensible)
payments ──< receipts

business_days ──< orders, payments, discounts, cancellation_requests (all scoped by businessDayId)

inventory_items ──< inventory_transactions (STOCK_IN | STOCK_OUT | ADJUSTMENT | WASTAGE)

printers: standalone config table (kitchen + receipt printers)
refresh_tokens >── users (revocable sessions)

audit_logs: standalone, append-only, references user + entity by (entityType, entityId)
```

Key relational decisions:
- **`table_sessions`** is the join between a table's occupied period and the order(s) placed during it. A table becomes `OCCUPIED` when a session opens (first order submitted) and `AVAILABLE` only when the session closes (bill settled) — this satisfies §15 without conflating "order submitted" with "table free".
- **Orders are never deleted.** Cancellation is a status transition (`CANCEL_REQUESTED` → `CANCELLED`) gated by a `cancellation_requests` row requiring manager approval (§17).
- **Payments settle a `Bill`, not a bare `Order`.** §12 requires the cashier to be able to "combine orders when authorized" — one table session can produce multiple orders (rounds of food), and one bill needs to cover all of them at settlement. `Bill` aggregates one-or-more `Order`s via `bill_orders`; `Payment` references the `Bill`. A single-order bill is just the common case (bill of one), so this doesn't complicate the normal path.
- **`business_days`** scopes every financial row so day-close reporting is a simple filter, and a closed day flips an `isClosed` flag that middleware checks before allowing mutations to rows in that day (§19).
- **`audit_logs`** has no update/delete route exposed anywhere in the API — only inserts, performed by services, never by controllers directly, so every mutation path is forced through the same logging call.

---

## 4. Prisma Schema Plan (models, abbreviated)

```prisma
enum Role { OWNER MANAGER CASHIER WAITER KITCHEN }
enum TableStatus { AVAILABLE OCCUPIED RESERVED NEEDS_ATTENTION }
enum OrderStatus {
  DRAFT SUBMITTED PREPARING READY SERVED
  PARTIALLY_PAID PAID CANCEL_REQUESTED CANCELLED VOIDED
}
enum KitchenStatus { NEW PREPARING READY }
enum PaymentMethodType { CASH MPESA CARD }
enum DiscountType { PERCENTAGE FIXED }
enum InventoryTxType { STOCK_IN STOCK_OUT ADJUSTMENT WASTAGE }

model User {
  id, name, email, passwordHash, role, isActive,
  createdAt, updatedAt
}

model RestaurantSettings {
  id (singleton), name, phone, address, hours(json), socials(json)
}

model Table {
  id, number, capacity, status, notes, createdAt, updatedAt
  sessions TableSession[]
}

model TableSession {
  id, tableId, openedAt, closedAt?, openedById
  orders Order[]
}

model Category { id, name, sortOrder, isActive }
model MenuItem {
  id, categoryId, name, description, price(Decimal), imageUrl,
  isAvailable, taxRate?, createdAt, updatedAt
}
model Modifier { id, name, priceDelta(Decimal) }
model MenuItemModifier { menuItemId, modifierId } // join table

model Order {
  id, orderNumber(int, from Postgres sequence, unique), tableSessionId, waiterId,
  status, subtotal, discountTotal, taxTotal, total,
  businessDayId, notes?, createdAt, updatedAt
  items OrderItem[]
  kitchenOrder KitchenOrder?
  billOrders BillOrder[]
  discounts Discount[]
  cancellationRequests CancellationRequest[]
}
model OrderItem {
  id, orderId, menuItemId, nameSnapshot, priceSnapshot(Decimal),
  quantity, notes?
  modifiers OrderItemModifier[]
}
model OrderItemModifier { orderItemId, modifierId, nameSnapshot, priceDeltaSnapshot }

model KitchenOrder {
  id, orderId, status, printedAt?, printFailedAt?, createdAt
  items KitchenOrderItem[] // denormalized snapshot for the ticket
}
model KitchenOrderItem { kitchenOrderId, name, quantity, notes? }

model Bill {
  id, tableSessionId, cashierId, status(OPEN|PAID), total(Decimal),
  createdAt
  orders BillOrder[]
  payments Payment[]
}
model BillOrder { billId, orderId } // join: which orders this bill covers

model PaymentMethod { id, code(CASH|MPESA|CARD), label, isEnabled }
model Payment {
  id, billId, methodId, amount(Decimal), receiptId?, cashierId,
  createdAt, voidedAt?, voidedById?
}
model Receipt {
  id, paymentId, receiptNumber(int, from Postgres sequence, unique),
  printedAt?, reprintCount
}

model Printer {
  id, name, type(KITCHEN|RECEIPT), ip, port, isEnabled, createdAt
}

model RefreshToken {
  id, userId, tokenHash, expiresAt, revokedAt?, createdAt
}

model Discount {
  id, orderId, type, value, reason, appliedById, approvedById?, createdAt
}

model CancellationRequest {
  id, orderId, requestedById, reason, status(PENDING|APPROVED|REJECTED),
  approvedById?, decidedAt?, createdAt
}

model BusinessDay {
  id, openedAt, closedAt?, openedById, closedById?, isClosed,
  cashTotal?, mpesaTotal?, cardTotal?, grandTotal?
}

model InventoryItem { id, name, unit, quantityOnHand, lowStockThreshold }
model InventoryTransaction { id, inventoryItemId, type, quantity, note?, userId, createdAt }

model AuditLog {
  id, userId?, action, entityType, entityId, oldValue(json)?, newValue(json)?,
  ip?, userAgent?, createdAt
}
```

All money fields use `Decimal` (never Float), with one shared formatting/parsing helper in `packages/types` so server, POS, and website never round differently. All primary keys UUID (`@default(uuid())`) except `Order.orderNumber` and `Receipt.receiptNumber`, which are `Int`s generated by atomically incrementing a row in a `Counter` table inside the same transaction as the create — a single `UPDATE ... SET value = value + 1` is atomic on both SQLite and Postgres, so this avoids the classic `max(orderNumber)+1` race condition without relying on a Postgres-only `CREATE SEQUENCE`. Indexes on `Order.orderNumber`, `Order.status`, `Order.businessDayId`, `Order.tableSessionId`, `Payment.billId`, `BillOrder.(billId, orderId)`, `AuditLog.(entityType, entityId)`, `AuditLog.createdAt`.

**Enum caveat discovered during implementation**: SQLite has no native enum type, so on the local-dev schema every enum (`Role`, `OrderStatus`, `TableStatus`, etc.) is a `String` column instead, with the allowed values documented in a comment next to each field and enforced by shared TypeScript unions in `packages/types` plus Zod schemas in `packages/validation` on every request. When migrating to Postgres, convert these back to real Prisma `enum` types so the database enforces the constraint natively, not just the application layer.

---

## 5. API Architecture

- REST, JSON, versioned under `/api/v1`.
- Every mutating request body validated with a shared Zod schema from `packages/validation` via middleware before hitting the controller.
- Consistent envelope: `{ data }` on success, `{ error: { code, message } }` on failure, correct HTTP status codes (400 validation, 401/403 auth, 404, 409 conflict, 422 business-rule violation, 500).
- Pagination via `?page=&pageSize=` on list endpoints (orders, audit logs, reports).
- Idempotency: `POST /orders/:id/send` and `POST /payments` accept a client-generated `idempotencyKey` to protect against double-submit on flaky LAN connections (§29 double-payment prevention).

Representative surface (matches §37, extended slightly):
```
POST   /api/v1/auth/login
POST   /api/v1/auth/logout
GET    /api/v1/auth/me

GET    /api/v1/tables
GET    /api/v1/tables/:id
PATCH  /api/v1/tables/:id            (notes, manual status - manager)

GET    /api/v1/menu                  (public: categories + items, cached)
POST   /api/v1/menu/categories       (manager)
POST   /api/v1/menu/items            (manager)
PATCH  /api/v1/menu/items/:id        (manager)

GET    /api/v1/orders
POST   /api/v1/orders                (waiter creates DRAFT)
GET    /api/v1/orders/:id
PATCH  /api/v1/orders/:id            (edit line items while DRAFT/SUBMITTED)
POST   /api/v1/orders/:id/send       (→ SUBMITTED, creates KOT, emits kot.created)
POST   /api/v1/orders/:id/cancel-request
POST   /api/v1/orders/:id/cancel-request/:reqId/approve   (manager)
POST   /api/v1/orders/:id/cancel-request/:reqId/reject    (manager)

GET    /api/v1/kitchen/orders
POST   /api/v1/kitchen/orders/:id/preparing
POST   /api/v1/kitchen/orders/:id/ready

POST   /api/v1/bills                 (open a bill covering one or more orders in a session)
GET    /api/v1/bills/:id
POST   /api/v1/payments              (settle a bill; transactional, idempotency-keyed)
GET    /api/v1/payments/:id/receipt  (PDF or print job)
POST   /api/v1/receipts/:id/reprint

GET    /api/v1/business-days/current
POST   /api/v1/business-days/open
POST   /api/v1/business-days/close

GET    /api/v1/reports/daily
GET    /api/v1/reports/products
GET    /api/v1/reports/staff
GET    /api/v1/reports/payments
GET    /api/v1/reports/cancellations

GET    /api/v1/audit

GET    /api/v1/printers
POST   /api/v1/printers/:id/test-print
```

Public website only ever calls `GET /api/v1/menu` and `GET /api/v1/settings` — both unauthenticated, read-only, rate-limited.

---

## 6. Authentication / Authorization Model

- JWT access token (short-lived, ~15 min) + rotating refresh token stored server-side (revocable, enables forced logout / account disabling per §30).
- `requireAuth` middleware verifies JWT; `requireRole(...roles)` middleware enforces RBAC **on every route** — the frontend hides buttons for UX only, never as the actual gate.
- Permission matrix (enforced server-side, not just documented):

| Action | OWNER | MANAGER | CASHIER | WAITER | KITCHEN |
|---|---|---|---|---|---|
| Create/send order | ✓ | ✓ | – | ✓ | – |
| View kitchen queue, update KOT status | ✓ | ✓ | – | – | ✓ |
| Settle payment, print receipt | ✓ | ✓ | ✓ | – | – |
| Request cancellation | ✓ | ✓ | ✓ | ✓ | – |
| Approve/reject cancellation | ✓ | ✓ | – | – | – |
| Apply discount | ✓ | ✓ | – | – | – |
| Edit menu/prices | ✓ | ✓ | – | – | – |
| Manage users | ✓ | ✓ (not OWNER accounts) | – | – | – |
| Open/close business day | ✓ | ✓ | – | – | – |
| View reports / audit log | ✓ | ✓ | – | – | – |

- Passwords hashed with **bcrypt** (confirmed).
- Rate limiting on `/auth/login` to blunt brute force. CORS locked to configured origins (POS app origin + website origin). Standard secure headers via `helmet`.
- WebSocket connections authenticate the same JWT on handshake (not just REST) — an unauthenticated or expired socket is rejected before joining any room. Rooms are scoped by role and by table/business-day so, e.g., a waiter's client never receives another table's KOT or any payment/financial event.

---

## 7. POS Workflow (state machine view)

```
Table: AVAILABLE ──(waiter opens table, adds items, SEND ORDER)──> OCCUPIED
Order: DRAFT ──(send)──> SUBMITTED ──(kitchen starts)──> PREPARING
       ──(kitchen ready)──> READY ──(waiter marks served)──> SERVED
       ──(cashier settles full amount)──> PAID
       ──(partial payment)──> PARTIALLY_PAID ──(remainder paid)──> PAID
Table: OCCUPIED ──(order PAID, session closed)──> AVAILABLE

Cancellation side-channel (any non-terminal state):
  SUBMITTED/PREPARING/etc ──(waiter/cashier requests)──> CANCEL_REQUESTED
  ──(manager approves)──> CANCELLED
  ──(manager rejects)──> back to prior status
```

Real-time events (Socket.IO, room-scoped by role/table so clients don't receive irrelevant noise):
`order.created`, `order.updated`, `kot.created`, `kot.preparing`, `kot.ready`, `payment.completed`, `table.updated`, `cancellation.requested`, `cancellation.approved`, `cancellation.rejected`.

Every POS screen falls back to polling (e.g. every 10s) if the socket disconnects, and shows a "Connection lost — reconnecting..." banner rather than silently going stale (§11, §33).

### 7a. Online orders (2026-09-18)

The same state machine, reached a different way. `RestaurantTable.kind` is
`DINE_IN | ONLINE`, and one controlled pseudo-table (numbered `ONLINE`)
carries online orders:

```
ONLINE tile ──(new order, add items, SEND ORDER)──> a NEW TableSession
  ...then identical to dine-in: KOT ──> bill ──> cashier ──> payment

The ONLINE pseudo-table holds MANY open sessions at once (one per order);
a dine-in table still holds exactly one. Enforced in orderService AND
by the TableSession_one_open_* triggers, which apply to DINE_IN only.

It never enters OCCUPIED — it is a launcher, not a place.
```

There is deliberately no TAKEAWAY kind. A takeaway is sold as ordinary menu
items ("Take Away Chicken", "Take Away Packaging") priced in Menu
Management, so it is a normal order on a normal table and needs no order
type, session rule or report category of its own.

Because an online order is an ordinary `TableSession` on an ordinary
`RestaurantTable`, `tableNumber` stayed non-null throughout and the KOT,
bill and receipt print through exactly the same document builder. Nothing in
printing, stock deduction, the bill lock, shifts, discrepancies or shortage
accountability distinguishes an online order from a table.

A fourth `PaymentMethod` (`ONLINE`, "Paid Online") records money the
delivery platform already collected. It is revenue — business day, daily
summary, every sales report — but deliberately not one of the reconciliation
rails in `domain/paymentRails.ts`, because none of it ever reaches the
drawer. `DRAWER_PAYMENT_METHOD_CODES` is the narrower set that expenses,
withdrawals and shortage recoveries use.

### 7b. Online settlement (2026-09-19)

`ONLINE` says where the **order** came from, not where the **money** went.
An online order settled at the counter is an ordinary `CASH`/`MPESA`/`CARD`
payment carrying an `"Online ..."` `Payment.channel`, so its money lands in
the ordinary Cash, M-Pesa and Card accounts. There is no separate financial
"Online" account, and the online bill offers exactly three buttons — Online
Cash, Online M-Pesa, Online Card. Dine-in is untouched.

"Paid Online" is therefore a payment *state*, not a settlement button: it
has its own *Mark as paid online* action on the online bill.

`domain/paymentRails.ts` gains a sixth rail, `MPESA_ONLINE`, with
`CashierShift.mpesaOnlineCounted` to count it. Without it `railForPayment`
returned null for the `"Online M-Pesa"` channel and every close raised a
false overage. `SHIFT_COUNT_FIELD_BY_RAIL` (`packages/types/src/enums.ts`)
is now the single source tying rail keys to counted columns, and
`PaymentRail["key"]` derives from it, so a rail without a counted column
does not compile.

Total Revenue on the manager dashboard is `Cash + M-Pesa + Card + Paid
Online`; it previously stopped at the three drawer rails. Each bucket is
summed from the payment records, and a payment has exactly one `methodCode`,
so counter-settled online money sits inside Cash/M-Pesa/Card and is never
added twice.

---

### 7c. Delivery details on printed documents (2026-09-22)

An online order's customer name and delivery address print on the **bill and
the receipt**, directly under the `Table:` line. They are carried as an
optional `DeliveryDetails` on `ReceiptDocumentInput`/`BillDocumentInput` and
gated in `documentService.deliveryFor` on the table's `kind` being `ONLINE`,
not on the fields being non-null — so a dine-in session can never grow a
"Deliver to:" line however its columns were filled in.

A value too long to sit beside its label gets the label on its own line and
wraps underneath as a `note` row. This matters because `formatPairLines`
right-aligns a pair's value at full length and wraps only the LABEL, so an
address in a `pair` row would run past the 48-column ticket. Reusing the
existing row kinds means the thermal ticket, the receipt PDF and the
on-screen preview render it identically, with no new renderer branches.

The **KOT carries no customer or delivery details** by decision, not
oversight: it has no prices, no totals and no payment either. The kitchen
cooks from the items and the kitchen note; the bill and receipt are what go
out with the food.

---

## 8. Website Architecture

Fully separate SPA (or could be pre-rendered/SSG later for SEO — deferred), sharing only: brand tokens, and two read-only endpoints (`/menu`, `/settings`). No auth, no orders, no shared components beyond primitives in `packages/ui`. Deployed independently from the POS so a POS outage/update never touches the public site, and vice versa.

---

## 9. LAN / Deployment Architecture

```
                    RESTAURANT ROUTER (LAN, no internet required)
                                |
        +------------+---------+---------+------------+
        |            |                   |            |
     WAITER       CASHIER            MANAGER       KITCHEN
    (Tauri POS)  (Tauri POS)        (Tauri POS)  (browser kiosk tab)
        |            |                   |            |
        +------------+---------+---------+------------+
                                |
                       POS SERVER (this LAN box)
                    Node/Express + PostgreSQL
                    Runs as a local service (pm2 / systemd / Windows service)
                                |
                          Kitchen Printer (network, ESC/POS)
                          Receipt Printer (network/USB, ESC/POS)
```

- Server binds to the LAN IP; POS clients are configured with the server's LAN address at setup (a small `.env`/settings screen, not hardcoded).
- Public website is deployed separately (any standard static host / small VPS) since it needs to be internet-reachable; it is **not** on the restaurant LAN and has no path to the POS server or its database.
- Backups: nightly `pg_dump` to local disk + optional off-site copy — this is the "sync can be added later" hook mentioned in §31/§47, not built now.

---

## 10. Printer Architecture

```
PrinterService (interface: print(job), testPrint(), getStatus())
   ├── KitchenPrinterAdapter   (ESC/POS over network socket, IP:port from printers table)
   └── ReceiptPrinterAdapter   (ESC/POS network or USB; PDF fallback always available)
```

- Printer config stored in DB (`printers` table: name, type, ip, port, isEnabled) with a manager-facing settings screen and a "test print" button (§32).
- Print calls are **fire-and-forget relative to the business transaction**: sending a KOT or completing a payment commits to the database first; printing is attempted after and its outcome (`printedAt` / `printFailedAt`) is recorded on the `KitchenOrder`/`Receipt` row, with a manual "Retry Print" action in the UI (§9, §33). A print failure never rolls back or blocks an order/payment.

---

## 11. Folder Structure

```
bit-bladi/
├── apps/
│   ├── web/            # public website (Vite + React)
│   ├── pos/            # POS app (Vite + React, Tauri-wrapped)
│   └── server/
│       ├── src/
│       │   ├── routes/
│       │   ├── controllers/
│       │   ├── services/
│       │   ├── repositories/
│       │   ├── middleware/
│       │   ├── validators/
│       │   ├── websocket/
│       │   ├── printing/
│       │   └── lib/ (logger, jwt, prisma client)
│       └── test/
├── packages/
│   ├── ui/
│   ├── types/
│   ├── validation/
│   └── config/
├── prisma/
│   ├── schema.prisma
│   ├── migrations/
│   └── seed.ts
├── docs/
│   └── ARCHITECTURE.md   (this file)
├── scripts/
├── .env.example
├── .gitignore
├── README.md
├── package.json          (npm workspaces root)
└── docker-compose.yml    (postgres for local dev)
```

---

## 12. Development Phases

Following §48 as given, with a concrete "done" gate per phase (tests + typecheck + lint green, manual walkthrough) before moving on:

1. **Foundation** — monorepo, Prisma schema + migrations, auth, RBAC middleware, base UI kit, env config, seed data.
2. **Waiter POS** — login, tables screen, menu browse/search, cart, send order, KOT creation.
3. **Kitchen** — kitchen screen, WebSocket live updates, preparing/ready, printer abstraction + kitchen printing.
4. **Cashier** — bill view, payment recording, receipt generation (print + PDF), reprint.
5. **Manager** — dashboard, menu management, user management, discounts, cancellation approval, reports, audit log viewer, business day open/close.
6. **Website** — home, menu (API-driven), about, contact.
7. **Hardening** — fuller test coverage, security pass, performance pass, deployment docs for LAN install.

---

## 13. Risk Analysis

| Risk | Mitigation |
|---|---|
| Frontend-only totals/permissions get trusted, enabling tampering | All totals recalculated server-side on every mutating request; RBAC middleware on every route regardless of UI (§29, §30). |
| Double payment / duplicate receipt from network retry on flaky LAN | Idempotency keys on `send order` and `payment` endpoints; DB transaction + unique constraint on `receiptNumber`. |
| Kitchen printer offline mid-service blocks orders | Print is async/best-effort after DB commit; failure recorded, retry action provided, order flow never blocked. |
| Two cashiers settle the same order concurrently | Order settlement wrapped in a DB transaction with a status check (`WHERE status IN (SUBMITTED..READY..SERVED)`) so a second concurrent settle sees it already `PAID` and is rejected with 409. |
| Waiter/cashier deletes an order to hide a mistake | Deletion is not exposed anywhere in the API; only status transitions exist, cancellation requires manager approval, everything is audit-logged. |
| Scope creep — inventory/online ordering/M-Pesa API dragged into v1 | Explicitly deferred per §23/§13/§47; schema leaves room (payment method is already an enum/table, not hardcoded) but no integration code written now. |
| Tauri LAN discovery friction for staff (finding server IP) | Simple settings screen to set/store server address per device, not a hardcoded value; documented in README for setup. |
| Website and POS visually converging over time since they share `packages/ui` | Keep shared package limited to a handful of true primitives (Button, Badge, tokens) and let each app own its own layout/composition — reviewed each phase. |
| A table sends multiple rounds of food and the cashier needs to settle them as one bill (§12 "combine orders") | `Bill` aggregates one-or-more `Order`s via `BillOrder`; `Payment` references the bill, not a bare order, so combining is a first-class case rather than a later retrofit. |
| Unauthenticated or cross-role WebSocket subscriptions leaking financial/kitchen data | Socket handshake requires the same JWT as REST; rooms scoped by role and table/business-day. |

---

## 14. Testing Strategy

- **Unit** (Vitest): order total/discount/tax calculation, payment balance math, status-transition guards, permission checks — pure functions in `services/`.
- **Integration** (Vitest + Supertest against a test Postgres schema): login, create→send order, KOT creation, kitchen status updates, settle payment + receipt creation, cancellation request/approve/reject, business day close.
- **E2E** (Playwright): the full flow from §39 — waiter login → table → add items → send → kitchen sees KOT → kitchen ready → cashier opens bill → pays → receipt → table becomes available.
- CI gate: `typecheck`, `lint`, `test` all run on every change before a phase is considered done, per §49.

---

## Decisions Locked

1. **Password hashing**: bcrypt.
2. **Currency**: KES — all seed data, formatting, and report examples use this.
3. **Kitchen display device**: browser kiosk tab, not Tauri-wrapped.
4. **Receipt printing library**: node-thermal-printer (ESC/POS) is the natural choice — flagged now since §50 asks new dependencies be explained; will only be added when Phase 4 actually needs it, not before.

Revisions made after architecture review (all reflected above): payments now settle a `Bill` that can aggregate multiple orders per §12's "combine orders" requirement; `Order.orderNumber`/`Receipt.receiptNumber` are Postgres-sequence-backed integers instead of app-computed `max()+1`; `Printer` and `RefreshToken` are explicit Prisma models; WebSocket connections are authenticated and room-scoped, not just REST.

Architecture is confirmed. Proceeding to Phase 1: monorepo scaffold, Prisma schema + migrations, auth, RBAC, base UI kit, env config, and seed data.
