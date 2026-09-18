import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  BillDto,
  BusinessDayStatusDto,
  CategoryDto,
  CreateBillResponseBody,
  CreateOrderResponseBody,
  DailySummaryDto,
  FindOrderByNumberResponseBody,
  KitchenOrderDto,
  MenuAvailabilityRow,
  PaymentDiscrepancyDto,
  PaymentDto,
  PendingBillRow,
  PendingPrintedBillRow,
  PrintBillResponseBody,
  PrintDocumentDto,
  ReceiptDto,
  RecordPaymentResponseBody,
  RefundRequestDto,
  ShiftBalanceDto,
  ShiftDto,
  ShiftReportDto,
  OnlineOrderDto,
  OnlineOrderSummaryDto,
  TableDto,
  UnconfirmedPaymentDto,
  VoidPaymentResponseBody,
} from "@bit-bladi/types";
import type {
  CloseShiftInput,
  CreateOrderInput,
  OnlineOrderDetailsInput,
  OpenShiftInput,
  RecordPaymentInput,
  RequestRefundInput,
  VoidPaymentInput,
} from "@bit-bladi/validation";
import { useAuthedRequest } from "./useAuthedRequest";

export function useTablesQuery() {
  const request = useAuthedRequest();
  return useQuery({
    queryKey: ["tables"],
    queryFn: () => request<TableDto[]>("/tables"),
    refetchInterval: 15_000, // fallback if the socket connection drops (§11)
  });
}

export function useTableQuery(tableId: string) {
  const request = useAuthedRequest();
  return useQuery({
    queryKey: ["tables", tableId],
    queryFn: () => request<TableDto>(`/tables/${tableId}`),
    enabled: Boolean(tableId),
  });
}

// ── Online orders ────────────────────────────────────────────────────
//
// An online order is a session on the ONLINE pseudo-table, so everything
// here is keyed by session id, never table id: unlike a real table, that
// pseudo-table carries many open orders at once.

export function useOnlineOrdersQuery(enabled = true) {
  const request = useAuthedRequest();
  return useQuery({
    queryKey: ["online-orders"],
    queryFn: () => request<OnlineOrderSummaryDto[]>("/online-orders"),
    enabled,
    refetchInterval: 15_000, // same fallback cadence as the tables grid
  });
}

export function useOnlineOrderQuery(sessionId: string | null) {
  const request = useAuthedRequest();
  return useQuery({
    queryKey: ["online-orders", sessionId],
    queryFn: () => request<OnlineOrderDto>(`/online-orders/${sessionId}`),
    enabled: Boolean(sessionId),
  });
}

export function useUpdateOnlineOrderMutation() {
  const request = useAuthedRequest();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ sessionId, details }: { sessionId: string; details: OnlineOrderDetailsInput }) =>
      request<OnlineOrderDto>(`/online-orders/${sessionId}`, { method: "PATCH", body: details }),
    onSuccess: (data) => {
      queryClient.setQueryData(["online-orders", data.sessionId], data);
      queryClient.invalidateQueries({ queryKey: ["online-orders"] });
    },
  });
}

/** The waiter's Print Bill for one online order — the table version, by session. */
export function usePrintOnlineOrderBillMutation() {
  const request = useAuthedRequest();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ sessionId, reprint, reason }: { sessionId: string; reprint?: boolean; reason?: string }) =>
      request<{ success: boolean; reason: string | null; onlineOrder: OnlineOrderDto }>(
        `/online-orders/${sessionId}/bill/print`,
        { method: "POST", body: { reprint: Boolean(reprint), reason } }
      ),
    onSuccess: (data) => {
      queryClient.setQueryData(["online-orders", data.onlineOrder.sessionId], data.onlineOrder);
      queryClient.invalidateQueries({ queryKey: ["online-orders"] });
      queryClient.invalidateQueries({ queryKey: ["documents"] });
    },
  });
}

export function useMenuQuery() {
  const request = useAuthedRequest();
  return useQuery({ queryKey: ["menu"], queryFn: () => request<CategoryDto[]>("/menu"), refetchInterval: 20_000 });
}

/**
 * One printed document (RECEIPT / BILL / KOT) as the printer lays it out —
 * read-only, never assigns or changes anything on the server.
 */
export function usePrintDocumentQuery(path: string | null) {
  const request = useAuthedRequest();
  return useQuery({
    queryKey: ["documents", path],
    queryFn: () => request<PrintDocumentDto>(path!),
    enabled: Boolean(path),
    staleTime: 0,
  });
}

/**
 * How many of each stock-tracked dish can still be sold. The waiter screen
 * uses it to show OUT OF STOCK and to cap the cart; the socket's
 * stock.changed event refreshes it instantly, this poll is the fallback
 * (§11). The server re-checks every order regardless.
 */
export function useMenuAvailabilityQuery(enabled = true) {
  const request = useAuthedRequest();
  return useQuery({
    queryKey: ["menu", "availability"],
    queryFn: () => request<MenuAvailabilityRow[]>("/menu/availability"),
    enabled,
    refetchInterval: 10_000,
  });
}

export function useCreateOrderMutation() {
  const request = useAuthedRequest();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateOrderInput) =>
      request<CreateOrderResponseBody>("/orders", { method: "POST", body: input }),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["tables"] });
      if (data.kind === "DINE_IN") {
        queryClient.setQueryData(["tables", data.table.id], data.table);
      } else {
        // An online order's screen reads from the online-orders cache, and
        // the list behind the tile has just gained an order (or a round).
        queryClient.invalidateQueries({ queryKey: ["online-orders"] });
      }
    },
  });
}

/** The kitchen has no screen (§7) — this is the waiter's retry action for a KOT that failed to print. */
export function useRetryKotPrintMutation() {
  const request = useAuthedRequest();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (kitchenOrderId: string) =>
      request<KitchenOrderDto>(`/kitchen/orders/${kitchenOrderId}/retry-print`, { method: "POST" }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["tables"] }),
  });
}

/**
 * Prints the waiter's pre-payment bill straight to the configured printer —
 * same one-press-and-it's-sent-to-hardware flow as a KOT, no PDF preview
 * step (§ product decision 2026-09-09). `reprint`/`reason` only apply once
 * the bill has already been printed once (§11: reprints are manager-only,
 * always with a reason) — the first press never needs either.
 */
export function usePrintBillMutation() {
  const request = useAuthedRequest();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ tableId, reprint, reason }: { tableId: string; reprint?: boolean; reason?: string }) =>
      request<PrintBillResponseBody>(`/tables/${tableId}/bill/print`, {
        method: "POST",
        body: { reprint: Boolean(reprint), reason },
      }),
    onSuccess: (data) => {
      queryClient.setQueryData(["tables", data.table.id], data.table);
      // The first print gives the bill its permanent B-number — an open
      // preview picks it up.
      queryClient.invalidateQueries({ queryKey: ["documents"] });
    },
  });
}

/** Cashier's "find by order number" lookup — a search action, not a live query, so it's a mutation. */
export function useFindOrderByNumberMutation() {
  const request = useAuthedRequest();
  return useMutation({
    mutationFn: (orderNumber: number) =>
      request<FindOrderByNumberResponseBody>(`/orders/search?orderNumber=${orderNumber}`),
  });
}

/**
 * Opens (or re-reads) the bill for a dine-in table or one online order.
 * Exactly one of the two is sent — the server rejects both or neither, since
 * the ONLINE pseudo-table's id cannot identify a single order.
 */
export function useOpenBillMutation() {
  const request = useAuthedRequest();
  return useMutation({
    mutationFn: (target: { tableId: string } | { tableSessionId: string }) =>
      request<CreateBillResponseBody>("/bills", { method: "POST", body: target }),
  });
}

export function useBillQuery(billId: string | null) {
  const request = useAuthedRequest();
  return useQuery({
    queryKey: ["bills", billId],
    queryFn: () => request<BillDto>(`/bills/${billId}`),
    enabled: Boolean(billId),
    refetchInterval: 10_000,
  });
}

export function useRecordPaymentMutation() {
  const request = useAuthedRequest();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: RecordPaymentInput) =>
      request<RecordPaymentResponseBody>("/payments", { method: "POST", body: input }),
    onSuccess: (data) => {
      queryClient.setQueryData(["bills", data.bill.id], data.bill);
      queryClient.invalidateQueries({ queryKey: ["tables"] });
    },
  });
}

/** Manager/Owner only (§ VOID_PAYMENT) — reverses a mistakenly-recorded payment. */
export function useVoidPaymentMutation() {
  const request = useAuthedRequest();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ paymentId, input }: { paymentId: string; input: VoidPaymentInput }) =>
      request<VoidPaymentResponseBody>(`/payments/${paymentId}/void`, { method: "POST", body: input }),
    onSuccess: (data) => {
      queryClient.setQueryData(["bills", data.bill.id], data.bill);
      queryClient.invalidateQueries({ queryKey: ["tables"] });
    },
  });
}

/** Today's sales total/transactions/payment breakdown — a cashier can see this too (VIEW_DAILY_SALES), not just owner/manager. */
export function useDailySummaryQuery() {
  const request = useAuthedRequest();
  return useQuery({ queryKey: ["reports", "daily"], queryFn: () => request<DailySummaryDto>("/reports/daily") });
}

export function usePrintReceiptMutation() {
  const request = useAuthedRequest();
  return useMutation({
    mutationFn: (receiptId: string) => request<ReceiptDto>(`/receipts/${receiptId}/print`, { method: "POST" }),
  });
}

// ── Cashier shifts (§ CRITICAL — cashier balancing before shift report) ─

/** The cashier's own currently-open shift, or null if they haven't opened one. Running a shift is cashier-only (RUN_SHIFT) — pass enabled:false for any other role. */
export function useMyShiftQuery(enabled = true) {
  const request = useAuthedRequest();
  return useQuery({
    queryKey: ["shifts", "mine"],
    queryFn: () => request<ShiftDto | null>("/shifts/mine"),
    enabled,
  });
}

export function useOpenShiftMutation() {
  const request = useAuthedRequest();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: OpenShiftInput) => request<ShiftDto>("/shifts", { method: "POST", body: input }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["shifts"] }),
  });
}

/**
 * Live preview of the cash balance / pending-bills / invalid-payments gate
 * — the frontend uses this to show/hide "Close Shift" and "Print Final
 * Report", but the backend re-checks everything itself on close/report
 * (§ security rule: never enforce this in the UI alone).
 */
/** The five counted figures entered at close — cash plus every non-cash rail. */
export type ShiftCounts = Partial<
  Record<"cashCounted" | "mpesaPaybillCounted" | "mpesaSendMoneyCounted" | "mpesaPochiCounted" | "cardCounted", number>
>;

export function useShiftBalanceQuery(shiftId: string | null, counts: ShiftCounts = {}) {
  const request = useAuthedRequest();
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(counts)) {
    if (value !== undefined && Number.isFinite(value)) params.set(key, String(value));
  }
  const qs = params.toString();
  return useQuery({
    queryKey: ["shifts", shiftId, "balance", qs],
    queryFn: () => request<ShiftBalanceDto>(`/shifts/${shiftId}/balance${qs ? `?${qs}` : ""}`),
    enabled: Boolean(shiftId),
    refetchInterval: 20_000,
  });
}

// ── Accountability (pending printed bills, confirmations, refunds) ───

/** Every printed-but-unpaid bill in the restaurant — printing a bill never means it was paid. */
export function usePendingPrintedBillsQuery(enabled = true) {
  const request = useAuthedRequest();
  return useQuery({
    queryKey: ["bills", "pending-printed"],
    queryFn: () => request<PendingPrintedBillRow[]>("/bills/pending-printed"),
    enabled,
    refetchInterval: 15_000,
  });
}

/** A waiter's own printed-but-unpaid bills. */
export function useMyPendingPrintedBillsQuery(enabled = true) {
  const request = useAuthedRequest();
  return useQuery({
    queryKey: ["bills", "pending-printed", "mine"],
    queryFn: () => request<PendingPrintedBillRow[]>("/bills/pending-printed/mine"),
    enabled,
    refetchInterval: 30_000,
  });
}

/** Discrepancies recorded against the signed-in person (as waiter or cashier) — read-only. */
export function useMyDiscrepanciesQuery() {
  const request = useAuthedRequest();
  return useQuery({
    queryKey: ["discrepancies", "mine"],
    queryFn: () => request<PaymentDiscrepancyDto[]>("/discrepancies/mine"),
    refetchInterval: 30_000,
  });
}

/** Confirms a payment's money really arrived — never by the person who recorded it (server-enforced). */
export function useConfirmPaymentMutation() {
  const request = useAuthedRequest();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (paymentId: string) => request<PaymentDto>(`/payments/${paymentId}/confirm`, { method: "POST" }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["bills"] });
      queryClient.invalidateQueries({ queryKey: ["shifts"] });
      queryClient.invalidateQueries({ queryKey: ["discrepancies"] });
      queryClient.invalidateQueries({ queryKey: ["payments"] });
    },
  });
}

/**
 * Payments nobody has confirmed yet — for M-Pesa and card that means the
 * money hasn't been checked against the statement / terminal (the reference
 * was only typed in). Cash is included only when asked for.
 */
export function useUnconfirmedPaymentsQuery(includeCash = false, enabled = true) {
  const request = useAuthedRequest();
  return useQuery({
    queryKey: ["payments", "unconfirmed", includeCash],
    queryFn: () => request<UnconfirmedPaymentDto[]>(`/payments/unconfirmed${includeCash ? "?includeCash=true" : ""}`),
    enabled,
    refetchInterval: 30_000,
  });
}

/** Is the business day open, and has it been open too long? Every role sees this. */
export function useBusinessDayStatusQuery(enabled = true) {
  const request = useAuthedRequest();
  return useQuery({
    queryKey: ["business-day", "status"],
    queryFn: () => request<BusinessDayStatusDto>("/business-days/status"),
    enabled,
    refetchInterval: 60_000,
  });
}

/** Step 1 of a refund — only ever a request; a manager decides. */
export function useRequestRefundMutation() {
  const request = useAuthedRequest();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: RequestRefundInput) => request<RefundRequestDto>("/refunds", { method: "POST", body: input }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["bills"] });
      queryClient.invalidateQueries({ queryKey: ["refunds"] });
    },
  });
}

/** Step 3 of a refund — hand the money back, only once a manager has approved. */
export function useCompleteRefundMutation() {
  const request = useAuthedRequest();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (refundId: string) => request<RefundRequestDto>(`/refunds/${refundId}/complete`, { method: "POST" }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["bills"] });
      queryClient.invalidateQueries({ queryKey: ["refunds"] });
      queryClient.invalidateQueries({ queryKey: ["shifts"] });
    },
  });
}

export function usePendingBillsQuery(shiftId: string | null) {
  const request = useAuthedRequest();
  return useQuery({
    queryKey: ["shifts", shiftId, "pending-bills"],
    queryFn: () => request<PendingBillRow[]>(`/shifts/${shiftId}/pending-bills`),
    enabled: Boolean(shiftId),
  });
}

export function useCloseShiftMutation() {
  const request = useAuthedRequest();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ shiftId, input }: { shiftId: string; input: CloseShiftInput }) =>
      request<{ shift: ShiftDto; balance: ShiftBalanceDto }>(`/shifts/${shiftId}/close`, {
        method: "POST",
        body: input,
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["shifts"] }),
  });
}

export function useShiftReportQuery(shiftId: string | null) {
  const request = useAuthedRequest();
  return useQuery({
    queryKey: ["shifts", shiftId, "report"],
    queryFn: () => request<ShiftReportDto>(`/shifts/${shiftId}/report`),
    enabled: Boolean(shiftId),
    retry: false,
  });
}

export function usePrintShiftReportMutation() {
  const request = useAuthedRequest();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (shiftId: string) =>
      request<{ shift: ShiftDto }>(`/shifts/${shiftId}/report/print`, { method: "POST" }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["shifts"] }),
  });
}
