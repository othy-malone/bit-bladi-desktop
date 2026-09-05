import { useCallback } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  AuditLogDto,
  BusinessDayDto,
  CancellationReportRow,
  CancellationRequestDto,
  CategoryDto,
  DiscountDto,
  MenuItemDto,
  PaginatedResponse,
  PaymentReportRow,
  PrinterDto,
  ProductReportRow,
  PublicUser,
  ShiftBalanceDto,
  ShiftDto,
  StaffReportRow,
  TableDto,
} from "@bit-bladi/types";
import type {
  ApplyDiscountInput,
  CreateCategoryInput,
  CreateMenuItemInput,
  CreatePrinterInput,
  CreateTableInput,
  CreateUserInput,
  OverrideCloseShiftInput,
  RequestCancellationInput,
  UpdateMenuItemInput,
  UpdatePrinterInput,
  UpdateTableInput,
  UpdateUserInput,
} from "@bit-bladi/validation";
import { apiRequest, type RequestOptions } from "./apiClient";
import { useAuth } from "./AuthContext";

function useAuthedRequest() {
  const { accessToken } = useAuth();
  return useCallback(
    <T,>(path: string, options?: Omit<RequestOptions, "accessToken">) =>
      apiRequest<T>(path, { ...options, accessToken }),
    [accessToken]
  );
}

// ── Menu management ──────────────────────────────────────────────────

export function useMenuManagementQuery() {
  const request = useAuthedRequest();
  return useQuery({ queryKey: ["menu", "manage"], queryFn: () => request<CategoryDto[]>("/menu/manage") });
}

export function useCreateCategoryMutation() {
  const request = useAuthedRequest();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateCategoryInput) =>
      request<CategoryDto>("/menu/categories", { method: "POST", body: input }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["menu"] }),
  });
}

export function useCreateMenuItemMutation() {
  const request = useAuthedRequest();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateMenuItemInput) =>
      request<MenuItemDto>("/menu/items", { method: "POST", body: input }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["menu"] }),
  });
}

export function useUpdateMenuItemMutation() {
  const request = useAuthedRequest();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: UpdateMenuItemInput }) =>
      request<MenuItemDto>(`/menu/items/${id}`, { method: "PATCH", body: input }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["menu"] }),
  });
}

// ── User management ──────────────────────────────────────────────────

export function useUsersQuery() {
  const request = useAuthedRequest();
  return useQuery({ queryKey: ["users"], queryFn: () => request<PublicUser[]>("/users") });
}

export function useCreateUserMutation() {
  const request = useAuthedRequest();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateUserInput) => request<PublicUser>("/users", { method: "POST", body: input }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["users"] }),
  });
}

export function useUpdateUserMutation() {
  const request = useAuthedRequest();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: UpdateUserInput }) =>
      request<PublicUser>(`/users/${id}`, { method: "PATCH", body: input }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["users"] }),
  });
}

// ── Cancellations ────────────────────────────────────────────────────

export function usePendingCancellationsQuery() {
  const request = useAuthedRequest();
  return useQuery({
    queryKey: ["cancellations", "pending"],
    queryFn: () => request<CancellationRequestDto[]>("/cancellation-requests"),
    refetchInterval: 15_000,
  });
}

/**
 * Cancellation is manager-side only and now auto-approves in one call (see
 * cancellationService.requestCancellation), so "pending" is normally
 * always empty — this history view is what a manager actually wants to see.
 */
export function useAllCancellationsQuery() {
  const request = useAuthedRequest();
  return useQuery({
    queryKey: ["cancellations", "all"],
    queryFn: () => request<CancellationRequestDto[]>("/cancellation-requests/all"),
  });
}

function useCancellationDecisionMutation(decision: "approve" | "reject") {
  const request = useAuthedRequest();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      request<CancellationRequestDto>(`/cancellation-requests/${id}/${decision}`, { method: "POST" }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["cancellations"] });
      queryClient.invalidateQueries({ queryKey: ["tables"] });
    },
  });
}

export function useApproveCancellationMutation() {
  return useCancellationDecisionMutation("approve");
}

export function useRejectCancellationMutation() {
  return useCancellationDecisionMutation("reject");
}

/** Manager-only — cancels the order immediately (see cancellationService.requestCancellation). */
export function useRequestCancellationMutation() {
  const request = useAuthedRequest();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ orderId, input }: { orderId: string; input: RequestCancellationInput }) =>
      request<CancellationRequestDto>(`/orders/${orderId}/cancel-request`, { method: "POST", body: input }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["cancellations"] });
      queryClient.invalidateQueries({ queryKey: ["tables"] });
    },
  });
}

// ── Discounts ────────────────────────────────────────────────────────

export function useApplyDiscountMutation() {
  const request = useAuthedRequest();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ orderId, input }: { orderId: string; input: ApplyDiscountInput }) =>
      request<DiscountDto>(`/orders/${orderId}/discount`, { method: "POST", body: input }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["bills"] }),
  });
}

// ── Business day ─────────────────────────────────────────────────────

export function useCurrentBusinessDayQuery() {
  const request = useAuthedRequest();
  return useQuery({
    queryKey: ["business-day", "current"],
    queryFn: () => request<BusinessDayDto | null>("/business-days/current"),
  });
}

export function useOpenBusinessDayMutation() {
  const request = useAuthedRequest();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => request<BusinessDayDto>("/business-days/open", { method: "POST" }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["business-day"] }),
  });
}

export function useCloseBusinessDayMutation() {
  const request = useAuthedRequest();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => request<BusinessDayDto>("/business-days/close", { method: "POST" }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["business-day"] });
      queryClient.invalidateQueries({ queryKey: ["reports"] });
    },
  });
}

// ── Reports (manager/owner-only: staff/product/cancellation detail) ────
// Daily sales summary lives in queries.ts — a cashier can see it too (VIEW_DAILY_SALES).

export function useProductReportQuery() {
  const request = useAuthedRequest();
  return useQuery({
    queryKey: ["reports", "products"],
    queryFn: () => request<ProductReportRow[]>("/reports/products"),
  });
}

export function useStaffReportQuery() {
  const request = useAuthedRequest();
  return useQuery({ queryKey: ["reports", "staff"], queryFn: () => request<StaffReportRow[]>("/reports/staff") });
}

export function usePaymentReportQuery() {
  const request = useAuthedRequest();
  return useQuery({
    queryKey: ["reports", "payments"],
    queryFn: () => request<PaymentReportRow[]>("/reports/payments"),
  });
}

export function useCancellationReportQuery() {
  const request = useAuthedRequest();
  return useQuery({
    queryKey: ["reports", "cancellations"],
    queryFn: () => request<CancellationReportRow[]>("/reports/cancellations"),
  });
}

// ── Printers ─────────────────────────────────────────────────────────
// One-printer-mode: today this list will normally have zero or one row.
// The UI treats it as "the printer" rather than a management table.

export function usePrintersQuery() {
  const request = useAuthedRequest();
  return useQuery({ queryKey: ["printers"], queryFn: () => request<PrinterDto[]>("/printers") });
}

export function useCreatePrinterMutation() {
  const request = useAuthedRequest();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreatePrinterInput) => request<PrinterDto>("/printers", { method: "POST", body: input }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["printers"] }),
  });
}

export function useUpdatePrinterMutation() {
  const request = useAuthedRequest();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: UpdatePrinterInput }) =>
      request<PrinterDto>(`/printers/${id}`, { method: "PATCH", body: input }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["printers"] }),
  });
}

// ── Table management (owner only — adding/removing tables) ──────────

export function useTablesForManagementQuery() {
  const request = useAuthedRequest();
  return useQuery({ queryKey: ["tables", "manage"], queryFn: () => request<TableDto[]>("/tables/manage") });
}

export function useCreateTableMutation() {
  const request = useAuthedRequest();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateTableInput) => request<TableDto>("/tables", { method: "POST", body: input }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["tables"] });
    },
  });
}

export function useUpdateTableMutation() {
  const request = useAuthedRequest();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: UpdateTableInput }) =>
      request<TableDto>(`/tables/${id}`, { method: "PATCH", body: input }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["tables"] });
    },
  });
}

// ── Cashier shifts (manager oversight + override) ───────────────────

export function useShiftsQuery(status?: "OPEN" | "CLOSED") {
  const request = useAuthedRequest();
  return useQuery({
    queryKey: ["shifts", "all", status ?? null],
    queryFn: () => request<ShiftDto[]>(`/shifts${status ? `?status=${status}` : ""}`),
  });
}

export function useShiftBalanceForOverrideQuery(shiftId: string | null) {
  const request = useAuthedRequest();
  return useQuery({
    queryKey: ["shifts", shiftId, "balance", null],
    queryFn: () => request<ShiftBalanceDto>(`/shifts/${shiftId}/balance`),
    enabled: Boolean(shiftId),
  });
}

/** Manager/owner force-close over an unresolved balance or pending bills — always requires a reason, always audited. */
export function useOverrideCloseShiftMutation() {
  const request = useAuthedRequest();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ shiftId, input }: { shiftId: string; input: OverrideCloseShiftInput }) =>
      request<{ shift: ShiftDto; balance: ShiftBalanceDto }>(`/shifts/${shiftId}/override-close`, {
        method: "POST",
        body: input,
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["shifts"] }),
  });
}

// ── Audit log ────────────────────────────────────────────────────────

export function useAuditLogQuery(cursor: string | null) {
  const request = useAuthedRequest();
  return useQuery({
    queryKey: ["audit", cursor],
    queryFn: () => request<PaginatedResponse<AuditLogDto>>(`/audit${cursor ? `?cursor=${cursor}` : ""}`),
  });
}
