import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  AnalyticsPeriod,
  AuditLogDto,
  BackupInfoDto,
  BackupStatusDto,
  BillLedgerRow,
  BusinessDayDto,
  CancellationReportRow,
  CancellationRequestDto,
  CashBalanceDto,
  CashWithdrawalDto,
  CategoryDto,
  DiscountDto,
  ExpenseAnalyticsDto,
  ExpenseCategoryDto,
  ExpenseDto,
  InventoryCategoryDto,
  InventoryItemDto,
  InventoryTransactionDto,
  ManagedCategoryDto,
  ManagedMenuItemDto,
  MenuItemDto,
  PaginatedResponse,
  PaymentBalancesDto,
  PaymentDiscrepancyDto,
  PaymentReportRow,
  PrinterDto,
  OnlinePaymentMethodRow,
  ProductReportRow,
  SalesByOrderTypeRow,
  PublicUser,
  RefundRequestDto,
  RefundStatus,
  RestaurantSettingsDto,
  SalesAnalyticsDto,
  ShiftBalanceDto,
  ShiftDto,
  StaffReportRow,
  TableDto,
} from "@bit-bladi/types";
import type {
  ApplyDiscountInput,
  AssignDiscrepancyInput,
  CreateDiscrepancyInput,
  ResolveDiscrepancyInput,
  CreateCategoryInput,
  CreateExpenseCategoryInput,
  CreateExpenseInput,
  CreateInventoryCategoryInput,
  CreateInventoryItemInput,
  CreateMenuItemInput,
  CreatePrinterInput,
  CreateTableInput,
  CreateUserInput,
  CreateWithdrawalInput,
  OverrideCloseShiftInput,
  RecordInventoryTransactionInput,
  RequestCancellationInput,
  SetMenuItemRecipeInput,
  UpdateExpenseInput,
  UpdateInventoryItemInput,
  UpdateMenuItemInput,
  UpdatePrinterInput,
  UpdateSettingsInput,
  UpdateTableInput,
  UpdateUserInput,
  VoidExpenseInput,
  VoidWithdrawalInput,
} from "@bit-bladi/validation";
import { useAuthedRequest } from "./useAuthedRequest";
import { useAuth } from "./AuthContext";
import { uploadMenuItemImage } from "./receiptPdf";

// ── Menu management ──────────────────────────────────────────────────

export function useMenuManagementQuery() {
  const request = useAuthedRequest();
  return useQuery({
    queryKey: ["menu", "manage"],
    queryFn: () => request<ManagedCategoryDto[]>("/menu/manage"),
  });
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
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["menu"] });
      // A rename carries over to the dish's own stock item.
      queryClient.invalidateQueries({ queryKey: ["inventory"] });
    },
  });
}

/** Replaces a dish's whole stock recipe — an empty list unlinks it from inventory. */
export function useSetMenuItemRecipeMutation() {
  const request = useAuthedRequest();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: SetMenuItemRecipeInput }) =>
      request<ManagedMenuItemDto>(`/menu/items/${id}/recipe`, { method: "PATCH", body: input }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["menu"] }),
  });
}

/** Permanent: removes the dish (and its own stock item) from Menu Management and Stock; history is kept — see menuService.deleteMenuItem. */
export function useDeleteMenuItemMutation() {
  const request = useAuthedRequest();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => request<void>(`/menu/items/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["menu"] });
      queryClient.invalidateQueries({ queryKey: ["inventory"] });
    },
  });
}

/**
 * Not built on useAuthedRequest (that helper only ever sends JSON) — photo
 * upload is a raw binary POST, see receiptPdf.ts's uploadMenuItemImage for
 * why that lives there instead of a duplicate binary-transport helper here.
 * `["menu"]` covers both this page's `["menu", "manage"]` and the
 * order-taking screen's `["menu"]` query — either could be showing this
 * item's card right now.
 */
export function useUploadMenuItemImageMutation() {
  const { accessToken } = useAuth();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ itemId, file }: { itemId: string; file: File }) => {
      if (!accessToken) throw new Error("Not signed in");
      return uploadMenuItemImage(itemId, file, accessToken);
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["menu"] }),
  });
}

export function useDeleteMenuItemImageMutation() {
  const request = useAuthedRequest();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (itemId: string) => request<MenuItemDto>(`/menu/items/${itemId}/image`, { method: "DELETE" }),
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

/** Permanent — unlike Disable there is no undo; history keeps the person's name (see userService.deleteUser). */
export function useDeleteUserMutation() {
  const request = useAuthedRequest();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => request<void>(`/users/${id}`, { method: "DELETE" }),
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
    mutationFn: (openingCash?: number) =>
      request<BusinessDayDto>("/business-days/open", { method: "POST", body: { openingCash } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["business-day"] }),
  });
}

export function useCloseBusinessDayMutation() {
  const request = useAuthedRequest();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (actualCashCounted?: number) =>
      request<BusinessDayDto>("/business-days/close", { method: "POST", body: { actualCashCounted } }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["business-day"] });
      queryClient.invalidateQueries({ queryKey: ["reports"] });
      queryClient.invalidateQueries({ queryKey: ["finance"] });
    },
  });
}

export function useCashBalanceQuery() {
  const request = useAuthedRequest();
  return useQuery({
    queryKey: ["business-day", "cash-balance"],
    queryFn: () => request<CashBalanceDto>("/business-days/cash-balance"),
    refetchInterval: 30_000,
  });
}

// ── Reports (manager/owner-only: staff/product/cancellation detail) ────
// Daily sales summary lives in queries.ts — a cashier can see it too (VIEW_DAILY_SALES).

// Each report covers one restaurant-local date (YYYY-MM-DD); null = today,
// live. A sale, payment or cancellation refreshes it at once (the page's
// socket listener); this once-a-minute poll is only the fallback for a
// dropped socket. Kept gentle on purpose: the server allows 600 requests per
// 15 minutes for the whole PC, and polling Reports' 8 sections every 10 s
// used all of it on its own (2026-10-04) — then even sign-in was refused.
const REPORT_REFRESH_MS = 60_000;

function useDatedReport<T>(name: string, date: string | null) {
  const request = useAuthedRequest();
  return useQuery({
    queryKey: ["reports", name, date],
    queryFn: () => request<T>(`/reports/${name}${date ? `?date=${date}` : ""}`),
    refetchInterval: REPORT_REFRESH_MS,
    placeholderData: keepPreviousData,
  });
}

export function useProductReportQuery(date: string | null = null) {
  return useDatedReport<ProductReportRow[]>("products", date);
}

export function useStaffReportQuery(date: string | null = null) {
  return useDatedReport<StaffReportRow[]>("staff", date);
}

export function usePaymentReportQuery(date: string | null = null) {
  return useDatedReport<PaymentReportRow[]>("payments", date);
}

/** Sales split by Dine-In / Online for the selected date. */
export function useSalesByOrderTypeQuery(date: string | null = null) {
  return useDatedReport<SalesByOrderTypeRow[]>("order-types", date);
}

/** Where the money for online orders actually arrived, by method, on the selected date. */
export function useOnlinePaymentsQuery(date: string | null = null) {
  return useDatedReport<OnlinePaymentMethodRow[]>("online-payments", date);
}

export function useCancellationReportQuery(date: string | null = null) {
  return useDatedReport<CancellationReportRow[]>("cancellations", date);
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

/** Removes a printer permanently — the screen confirms first. */
export function useDeletePrinterMutation() {
  const request = useAuthedRequest();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => request<void>(`/printers/${id}`, { method: "DELETE" }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["printers"] }),
  });
}

/** Sends a test ticket to one specific printer, bypassing the routing chains. */
export function useTestPrinterMutation() {
  const request = useAuthedRequest();
  return useMutation({
    mutationFn: (id: string) =>
      request<{ printed: boolean; failureReason: string | null }>(`/printers/${id}/test`, { method: "POST" }),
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

// ── Accountability (discrepancies, refunds, bill ledger) ─────────────

export function useDiscrepanciesQuery(status?: "OPEN" | "RESOLVED") {
  const request = useAuthedRequest();
  return useQuery({
    queryKey: ["discrepancies", "all", status ?? null],
    queryFn: () => request<PaymentDiscrepancyDto[]>(`/discrepancies${status ? `?status=${status}` : ""}`),
    refetchInterval: 20_000,
  });
}

function useAccountabilityInvalidation() {
  const queryClient = useQueryClient();
  return () => {
    queryClient.invalidateQueries({ queryKey: ["discrepancies"] });
    queryClient.invalidateQueries({ queryKey: ["bills"] });
    queryClient.invalidateQueries({ queryKey: ["shifts"] });
  };
}

/** A manager recording a shortage against a bill — amounts default to the bill's own records. */
export function useRaiseDiscrepancyMutation() {
  const request = useAuthedRequest();
  const invalidate = useAccountabilityInvalidation();
  return useMutation({
    mutationFn: (input: CreateDiscrepancyInput) =>
      request<PaymentDiscrepancyDto>("/discrepancies", { method: "POST", body: input }),
    onSuccess: invalidate,
  });
}

/**
 * The shortage accountability workflow. One hook per step, all
 * invalidating the same ["discrepancies"] key so every card on the page
 * re-reads together — the amounts on one shortage are computed from its
 * whole ledger, so a stale card would show a wrong balance.
 */
function useShortageStepMutation<TBody>(step: string) {
  const request = useAuthedRequest();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body?: TBody }) =>
      request<PaymentDiscrepancyDto>(`/discrepancies/${id}/${step}`, { method: "POST", body: body ?? {} }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["discrepancies"] }),
  });
}

export const useReviewShortageMutation = () => useShortageStepMutation<never>("review");
export const useAssignResponsibilityMutation = () =>
  useShortageStepMutation<{ assignments: { userId: string; amount: number }[]; reason: string }>("responsibility");
export const useAcknowledgeShortageMutation = () => useShortageStepMutation<{ userId?: string }>("acknowledge");
export const useApproveShortageMutation = () => useShortageStepMutation<{ reason?: string }>("approve");
export const useRecordRecoveryMutation = () =>
  useShortageStepMutation<{
    source: "CUSTOMER" | "RESPONSIBLE_PERSON";
    amount: number;
    methodCode: string;
    paidByUserId?: string;
    reference?: string;
  }>("recoveries");
export const useWriteOffShortageMutation = () =>
  useShortageStepMutation<{ amount: number; reason: string }>("write-off");

/** Printing reports honest success/failure rather than returning the shortage. */
export function usePrintShortageFormMutation() {
  const request = useAuthedRequest();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      request<{ printed: boolean; failureReason: string | null }>(`/discrepancies/${id}/print`, { method: "POST" }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["discrepancies"] }),
  });
}

export function useAssignDiscrepancyMutation() {
  const request = useAuthedRequest();
  const invalidate = useAccountabilityInvalidation();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: AssignDiscrepancyInput }) =>
      request<PaymentDiscrepancyDto>(`/discrepancies/${id}/assign`, { method: "POST", body: input }),
    onSuccess: invalidate,
  });
}

export function useResolveDiscrepancyMutation() {
  const request = useAuthedRequest();
  const invalidate = useAccountabilityInvalidation();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: ResolveDiscrepancyInput }) =>
      request<PaymentDiscrepancyDto>(`/discrepancies/${id}/resolve`, { method: "POST", body: input }),
    onSuccess: invalidate,
  });
}

export function useRefundsQuery(status?: RefundStatus) {
  const request = useAuthedRequest();
  return useQuery({
    queryKey: ["refunds", status ?? null],
    queryFn: () => request<RefundRequestDto[]>(`/refunds${status ? `?status=${status}` : ""}`),
    refetchInterval: 20_000,
  });
}

/** Manager APPROVE / REJECT — the reason is mandatory either way. */
export function useDecideRefundMutation() {
  const request = useAuthedRequest();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, decision, decisionReason }: { id: string; decision: "approve" | "reject"; decisionReason: string }) =>
      request<RefundRequestDto>(`/refunds/${id}/${decision}`, { method: "POST", body: { decisionReason } }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["refunds"] });
      queryClient.invalidateQueries({ queryKey: ["bills"] });
    },
  });
}

export function useBillLedgerQuery(limit = 100) {
  const request = useAuthedRequest();
  return useQuery({
    queryKey: ["bills", "ledger", limit],
    queryFn: () => request<BillLedgerRow[]>(`/bills/ledger?limit=${limit}`),
    refetchInterval: 30_000,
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

// ── Restaurant settings ──────────────────────────────────────────────

export function useRestaurantSettingsQuery() {
  const request = useAuthedRequest();
  return useQuery({ queryKey: ["settings"], queryFn: () => request<RestaurantSettingsDto>("/settings") });
}

export function useUpdateSettingsMutation() {
  const request = useAuthedRequest();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: UpdateSettingsInput) =>
      request<RestaurantSettingsDto>("/settings", { method: "PATCH", body: input }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["settings"] });
      // The backup copy folder lives in settings but is shown with the backup status.
      queryClient.invalidateQueries({ queryKey: ["backups"] });
    },
  });
}

// ── Backups ──────────────────────────────────────────────────────────

export function useBackupsQuery() {
  const request = useAuthedRequest();
  return useQuery({ queryKey: ["backups", "list"], queryFn: () => request<BackupInfoDto[]>("/backups") });
}

/** Last good backup, last failure, off-PC copy status — refreshed every minute. */
export function useBackupStatusQuery(enabled = true) {
  const request = useAuthedRequest();
  return useQuery({
    queryKey: ["backups", "status"],
    queryFn: () => request<BackupStatusDto>("/backups/status"),
    enabled,
    refetchInterval: 60_000,
  });
}

export function useCreateBackupMutation() {
  const request = useAuthedRequest();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => request<BackupInfoDto>("/backups", { method: "POST" }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["backups"] }),
  });
}

// ── Financial analytics (Manager Dashboard) ─────────────────────────

// The Dashboard's socket listener refreshes these at once on a sale; this
// once-a-minute poll is the fallback for a dropped socket — see
// REPORT_REFRESH_MS for why it must stay gentle.
const ANALYTICS_REFRESH_MS = 60_000;

function analyticsPath(kind: "sales-analytics" | "expense-analytics", period: AnalyticsPeriod, date: string | null) {
  return `/finance/${kind}?period=${period}${date ? `&date=${date}` : ""}`;
}

/** `date` (YYYY-MM-DD) picks the period containing that restaurant-local date; null = the current one, live. */
export function useSalesAnalyticsQuery(period: AnalyticsPeriod, date: string | null = null) {
  const request = useAuthedRequest();
  return useQuery({
    queryKey: ["finance", "sales-analytics", period, date],
    queryFn: () => request<SalesAnalyticsDto>(analyticsPath("sales-analytics", period, date)),
    refetchInterval: ANALYTICS_REFRESH_MS,
    placeholderData: keepPreviousData,
  });
}

export function useExpenseAnalyticsQuery(period: AnalyticsPeriod, date: string | null = null) {
  const request = useAuthedRequest();
  return useQuery({
    queryKey: ["finance", "expense-analytics", period, date],
    queryFn: () => request<ExpenseAnalyticsDto>(analyticsPath("expense-analytics", period, date)),
    refetchInterval: ANALYTICS_REFRESH_MS,
    placeholderData: keepPreviousData,
  });
}

/** All-time actual balances, deliberately NOT scoped by the period selector — see PaymentBalancesDto. */
export function usePaymentBalancesQuery() {
  const request = useAuthedRequest();
  return useQuery({
    queryKey: ["finance", "payment-balances"],
    queryFn: () => request<PaymentBalancesDto>("/finance/payment-balances"),
    refetchInterval: ANALYTICS_REFRESH_MS,
  });
}

// ── Expenses & cash withdrawals ──────────────────────────────────────

export function useExpenseCategoriesQuery() {
  const request = useAuthedRequest();
  return useQuery({
    queryKey: ["expense-categories"],
    queryFn: () => request<ExpenseCategoryDto[]>("/expenses/categories"),
  });
}

export function useCreateExpenseCategoryMutation() {
  const request = useAuthedRequest();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateExpenseCategoryInput) =>
      request<ExpenseCategoryDto>("/expenses/categories", { method: "POST", body: input }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["expense-categories"] }),
  });
}

export interface ExpenseFilters {
  from?: string;
  to?: string;
  categoryId?: string;
  [key: string]: string | undefined;
}

function toQueryString(filters: { [key: string]: string | undefined }): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value) params.set(key, value);
  }
  const qs = params.toString();
  return qs ? `?${qs}` : "";
}

function invalidateFinanceQueries(queryClient: ReturnType<typeof useQueryClient>) {
  queryClient.invalidateQueries({ queryKey: ["expenses"] });
  queryClient.invalidateQueries({ queryKey: ["finance"] });
  queryClient.invalidateQueries({ queryKey: ["business-day", "cash-balance"] });
}

export function useExpensesQuery(filters: ExpenseFilters) {
  const request = useAuthedRequest();
  return useQuery({
    queryKey: ["expenses", filters],
    queryFn: () => request<ExpenseDto[]>(`/expenses${toQueryString(filters)}`),
  });
}

export function useCreateExpenseMutation() {
  const request = useAuthedRequest();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateExpenseInput) => request<ExpenseDto>("/expenses", { method: "POST", body: input }),
    onSuccess: () => invalidateFinanceQueries(queryClient),
  });
}

export function useUpdateExpenseMutation() {
  const request = useAuthedRequest();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: UpdateExpenseInput }) =>
      request<ExpenseDto>(`/expenses/${id}`, { method: "PATCH", body: input }),
    onSuccess: () => invalidateFinanceQueries(queryClient),
  });
}

export function useVoidExpenseMutation() {
  const request = useAuthedRequest();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: VoidExpenseInput }) =>
      request<ExpenseDto>(`/expenses/${id}/void`, { method: "POST", body: input }),
    onSuccess: () => invalidateFinanceQueries(queryClient),
  });
}

export interface WithdrawalFilters {
  from?: string;
  to?: string;
  [key: string]: string | undefined;
}

export function useWithdrawalsQuery(filters: WithdrawalFilters) {
  const request = useAuthedRequest();
  return useQuery({
    queryKey: ["withdrawals", filters],
    queryFn: () => request<CashWithdrawalDto[]>(`/cash-withdrawals${toQueryString(filters)}`),
  });
}

export function useCreateWithdrawalMutation() {
  const request = useAuthedRequest();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateWithdrawalInput) =>
      request<CashWithdrawalDto>("/cash-withdrawals", { method: "POST", body: input }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["withdrawals"] });
      queryClient.invalidateQueries({ queryKey: ["finance"] });
      queryClient.invalidateQueries({ queryKey: ["business-day", "cash-balance"] });
    },
  });
}

export function useVoidWithdrawalMutation() {
  const request = useAuthedRequest();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: VoidWithdrawalInput }) =>
      request<CashWithdrawalDto>(`/cash-withdrawals/${id}/void`, { method: "POST", body: input }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["withdrawals"] });
      queryClient.invalidateQueries({ queryKey: ["finance"] });
      queryClient.invalidateQueries({ queryKey: ["business-day", "cash-balance"] });
    },
  });
}

// ── Inventory (Owner/Manager stock tracking) ────────────────────────

export function useInventoryCategoriesQuery() {
  const request = useAuthedRequest();
  return useQuery({
    queryKey: ["inventory", "categories"],
    queryFn: () => request<InventoryCategoryDto[]>("/inventory/categories"),
  });
}

export function useCreateInventoryCategoryMutation() {
  const request = useAuthedRequest();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateInventoryCategoryInput) =>
      request<InventoryCategoryDto>("/inventory/categories", { method: "POST", body: input }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["inventory", "categories"] }),
  });
}

export function useInventoryItemsQuery(includeInactive = false) {
  const request = useAuthedRequest();
  return useQuery({
    queryKey: ["inventory", "items", includeInactive],
    queryFn: () => request<InventoryItemDto[]>(`/inventory/items${includeInactive ? "?includeInactive=true" : ""}`),
    // Orders placed by waiters move these numbers without any action on
    // this screen. The socket's inventory.updated event is the fast path;
    // this poll is the fallback for when it can't connect (§11).
    refetchInterval: 60_000,
  });
}

export function useCreateInventoryItemMutation() {
  const request = useAuthedRequest();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateInventoryItemInput) =>
      request<InventoryItemDto>("/inventory/items", { method: "POST", body: input }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["inventory"] }),
  });
}

export function useUpdateInventoryItemMutation() {
  const request = useAuthedRequest();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: UpdateInventoryItemInput }) =>
      request<InventoryItemDto>(`/inventory/items/${id}`, { method: "PATCH", body: input }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["inventory"] });
      // The menu caches each recipe line's stock item name and unit, and
      // has no refetch interval — so renaming an item, changing its unit,
      // or deactivating it would otherwise leave Menu Management showing
      // the old name and unit, and a stale tracking status, for the rest
      // of the session. The merge mutation already does this.
      queryClient.invalidateQueries({ queryKey: ["menu"] });
    },
  });
}

/**
 * Permanently deletes a stock item (owner-only, irreversible). Invalidates
 * the menu too: deleting takes any dormant recipe lines with it, so a dish
 * that pointed at this item becomes untracked and its status on Menu
 * Management changes.
 */
export function useDeleteInventoryItemMutation() {
  const request = useAuthedRequest();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => request<void>(`/inventory/items/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["inventory"] });
      queryClient.invalidateQueries({ queryKey: ["menu"] });
    },
  });
}

/**
 * Folds a duplicate stock item into the one being kept. Invalidates the
 * menu as well as the inventory: merging re-points recipe lines, so a
 * dish's "uses per one sold" can name a different stock item afterwards.
 */
export function useMergeInventoryItemMutation() {
  const request = useAuthedRequest();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, intoId }: { id: string; intoId: string }) =>
      request<{ kept: InventoryItemDto; merged: InventoryItemDto; quantityMoved: string }>(
        `/inventory/items/${id}/merge`,
        { method: "POST", body: { intoId } }
      ),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["inventory"] });
      queryClient.invalidateQueries({ queryKey: ["menu"] });
    },
  });
}

export interface InventoryTransactionFilters {
  itemId?: string;
  from?: string;
  to?: string;
  [key: string]: string | undefined;
}

export function useInventoryTransactionsQuery(filters: InventoryTransactionFilters) {
  const request = useAuthedRequest();
  return useQuery({
    queryKey: ["inventory", "transactions", filters],
    queryFn: () => request<InventoryTransactionDto[]>(`/inventory/transactions${toQueryString(filters)}`),
  });
}

export function useRecordInventoryTransactionMutation() {
  const request = useAuthedRequest();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ itemId, input }: { itemId: string; input: RecordInventoryTransactionInput }) =>
      request<{ item: InventoryItemDto; transaction: InventoryTransactionDto }>(
        `/inventory/items/${itemId}/transactions`,
        { method: "POST", body: input }
      ),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["inventory"] }),
  });
}
