-- Staff accounts (2026-10-04): "Delete permanently" and the Waitress title.
--
-- deletedAt: set when a manager deletes an account permanently. The row and
-- its name stay, because orders, bills, payments, shifts, accountability
-- records and the audit log point at it; the account leaves Users for good
-- and can never sign in (isActive is set false with it).
--
-- staffTitle: "WAITRESS" on a WAITER account. A title, not a role, so the
-- User_role_check triggers of 20260911230000 and every permission check are
-- unchanged; null shows the role's own name.
--
-- Additive only: two nullable columns, no table rebuild, so the integrity
-- guards are untouched. Null on every existing account, which reads
-- correctly as "not deleted" and "no title".
ALTER TABLE "User" ADD COLUMN "deletedAt" DATETIME;
ALTER TABLE "User" ADD COLUMN "staffTitle" TEXT;
