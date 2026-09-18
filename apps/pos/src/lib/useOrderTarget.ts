import { useLocation, useParams } from "react-router-dom";
import type { ActiveSessionDto } from "@bit-bladi/types";
import { useOnlineOrderQuery, useTableQuery } from "./queries";

/**
 * What the one order screen is currently taking an order FOR.
 *
 * The screen itself is unchanged in every way that matters — same cart, same
 * menu, same "Already sent" list, same bill lock, same Print Bill. All that
 * differs between a dine-in table and an online order is where the live
 * session comes from and how a new order names its target, so that is all
 * this normalises. Everything downstream then reads one shape and never asks
 * which it is.
 *
 *   TABLE       /tables/:id             an existing dine-in table
 *   ONLINE      /online/:sessionId      an existing online order
 *   NEW_ONLINE  /online/new             an online order that does not exist yet
 *
 * A takeaway is not here: it is sold as ordinary "Take Away ..." menu items
 * on a normal table order, so it needs no target of its own.
 *
 * NEW_ONLINE has no server state at all, on purpose: an online order is
 * created by sending its first order, exactly as a dine-in session is. An
 * abandoned cart therefore leaves nothing behind — no empty session for the
 * cashier's pending-bills list to trip over.
 */
export type OrderTarget =
  | { mode: "TABLE"; tableId: string }
  | { mode: "ONLINE"; sessionId: string }
  | { mode: "NEW_ONLINE" };

export function useOrderTarget(): OrderTarget | null {
  const { id, sessionId } = useParams<{ id?: string; sessionId?: string }>();
  // "/online/new" carries no param of its own, so the path is what tells it
  // apart from "/online/:sessionId". React Router ranks the static segment
  // above the dynamic one, so "new" is never read as a session id.
  const { pathname } = useLocation();
  if (sessionId) return { mode: "ONLINE", sessionId };
  if (pathname === "/online/new") return { mode: "NEW_ONLINE" };
  if (id) return { mode: "TABLE", tableId: id };
  return null;
}

export interface OrderScreenState {
  target: OrderTarget | null;
  isLoading: boolean;
  isError: boolean;
  /** Null for a table nobody has ordered at yet, and always for NEW_ONLINE. */
  session: ActiveSessionDto | null;
  /** "Table 12" or "Online" — what the header shows. */
  heading: string | null;
  /** Only a real table has a floor status worth showing. */
  tableStatus: string | null;
  /** True for both online modes — drives the customer-details panel. */
  isOnline: boolean;
  /** Where "← Back" goes. */
  backPath: string;
  /** Where the settle button sends the cashier, once a bill exists. */
  settlePath: string | null;
  /** Which bill Print Bill acts on — a table's, or one online order's session. */
  printTarget: { tableId: string } | { sessionId: string } | null;
  /** The BILL preview endpoint for this target. */
  billDocumentPath: string | null;
}

export function useOrderScreen(target: OrderTarget | null): OrderScreenState {
  // Both hooks always run (rules of hooks); the one that doesn't apply is
  // disabled by a null/empty id and never fetches.
  const table = useTableQuery(target?.mode === "TABLE" ? target.tableId : "");
  const onlineOrder = useOnlineOrderQuery(target?.mode === "ONLINE" ? target.sessionId : null);

  if (target?.mode === "ONLINE") {
    return {
      target,
      isLoading: onlineOrder.isLoading,
      isError: onlineOrder.isError || (!onlineOrder.isLoading && !onlineOrder.data),
      session: onlineOrder.data?.session ?? null,
      heading: "Online",
      tableStatus: null,
      isOnline: true,
      backPath: "/online",
      settlePath: `/bills/session/${target.sessionId}`,
      printTarget: { sessionId: target.sessionId },
      billDocumentPath: `/documents/bills/session/${target.sessionId}`,
    };
  }

  if (target?.mode === "NEW_ONLINE") {
    return {
      target,
      isLoading: false,
      isError: false,
      session: null,
      heading: "Online",
      tableStatus: null,
      isOnline: true,
      backPath: "/online",
      settlePath: null,
      // Nothing to print until the first order creates the session.
      printTarget: null,
      billDocumentPath: null,
    };
  }

  const tableId = target?.mode === "TABLE" ? target.tableId : null;
  return {
    target,
    isLoading: table.isLoading,
    isError: !tableId || table.isError || (!table.isLoading && !table.data),
    session: table.data?.activeSession ?? null,
    heading: table.data ? `Table ${table.data.number}` : null,
    tableStatus: table.data?.status ?? null,
    isOnline: false,
    backPath: "/tables",
    settlePath: tableId ? `/bills/${tableId}` : null,
    printTarget: tableId ? { tableId } : null,
    billDocumentPath: tableId ? `/documents/bills/table/${tableId}` : null,
  };
}
