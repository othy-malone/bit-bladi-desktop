import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  BillDto,
  CategoryDto,
  CreateBillResponseBody,
  CreateOrderResponseBody,
  DailySummaryDto,
  FindOrderByNumberResponseBody,
  KitchenOrderDto,
  PendingBillRow,
  PrintBillResponseBody,
  ReceiptDto,
  RecordPaymentResponseBody,
  ShiftBalanceDto,
  ShiftDto,
  ShiftReportDto,
  TableDto,
  VoidPaymentResponseBody,
} from "@bit-bladi/types";
import type {
  CloseShiftInput,
  CreateOrderInput,
  OpenShiftInput,
  RecordPaymentInput,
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

export function useMenuQuery() {
  const request = useAuthedRequest();
  return useQuery({ queryKey: ["menu"], queryFn: () => request<CategoryDto[]>("/menu") });
}

export function useCreateOrderMutation() {
  const request = useAuthedRequest();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateOrderInput) =>
      request<CreateOrderResponseBody>("/orders", { method: "POST", body: input }),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["tables"] });
      queryClient.setQueryData(["tables", data.table.id], data.table);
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

export function useOpenBillMutation() {
  const request = useAuthedRequest();
  return useMutation({
    mutationFn: (tableId: string) =>
      request<CreateBillResponseBody>("/bills", { method: "POST", body: { tableId } }),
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
export function useShiftBalanceQuery(shiftId: string | null, cashCounted?: number) {
  const request = useAuthedRequest();
  return useQuery({
    queryKey: ["shifts", shiftId, "balance", cashCounted ?? null],
    queryFn: () =>
      request<ShiftBalanceDto>(
        `/shifts/${shiftId}/balance${cashCounted !== undefined ? `?cashCounted=${cashCounted}` : ""}`
      ),
    enabled: Boolean(shiftId),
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
