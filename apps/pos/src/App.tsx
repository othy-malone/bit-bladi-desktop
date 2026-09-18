import { lazy, Suspense } from "react";
import type { ReactNode } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { AuthProvider } from "./lib/AuthContext";
import { RequireAuth } from "./components/RequireAuth";
import { RoleHome } from "./components/RoleHome";
import { AppShell } from "./components/AppShell";
import { LoginPage } from "./pages/LoginPage";

// Route-level code splitting (§44): a waiter never loads the manager
// screens' code, a manager never loads the kitchen screen's, etc. — each
// role only downloads the chunk it actually uses.
const TablesPage = lazy(() => import("./pages/TablesPage").then((m) => ({ default: m.TablesPage })));
const TableOrderPage = lazy(() =>
  import("./pages/TableOrderPage").then((m) => ({ default: m.TableOrderPage }))
);
const BillPage = lazy(() => import("./pages/BillPage").then((m) => ({ default: m.BillPage })));
const OnlineOrdersPage = lazy(() =>
  import("./pages/OnlineOrdersPage").then((m) => ({ default: m.OnlineOrdersPage }))
);
const ManagerDashboardPage = lazy(() =>
  import("./pages/manager/ManagerDashboardPage").then((m) => ({ default: m.ManagerDashboardPage }))
);
const MenuManagementPage = lazy(() =>
  import("./pages/manager/MenuManagementPage").then((m) => ({ default: m.MenuManagementPage }))
);
const UserManagementPage = lazy(() =>
  import("./pages/manager/UserManagementPage").then((m) => ({ default: m.UserManagementPage }))
);
const CancellationsPage = lazy(() =>
  import("./pages/manager/CancellationsPage").then((m) => ({ default: m.CancellationsPage }))
);
const ReportsPage = lazy(() =>
  import("./pages/manager/ReportsPage").then((m) => ({ default: m.ReportsPage }))
);
const AuditLogPage = lazy(() =>
  import("./pages/manager/AuditLogPage").then((m) => ({ default: m.AuditLogPage }))
);
const PrinterSettingsPage = lazy(() =>
  import("./pages/manager/PrinterSettingsPage").then((m) => ({ default: m.PrinterSettingsPage }))
);
const ShiftPage = lazy(() => import("./pages/ShiftPage").then((m) => ({ default: m.ShiftPage })));
const SalesTodayPage = lazy(() =>
  import("./pages/SalesTodayPage").then((m) => ({ default: m.SalesTodayPage }))
);
const ManagerShiftsPage = lazy(() =>
  import("./pages/manager/ShiftsPage").then((m) => ({ default: m.ShiftsPage }))
);
const TableManagementPage = lazy(() =>
  import("./pages/manager/TableManagementPage").then((m) => ({ default: m.TableManagementPage }))
);
const SettingsPage = lazy(() =>
  import("./pages/manager/SettingsPage").then((m) => ({ default: m.SettingsPage }))
);
const ExpensesPage = lazy(() =>
  import("./pages/manager/ExpensesPage").then((m) => ({ default: m.ExpensesPage }))
);
const InventoryPage = lazy(() =>
  import("./pages/manager/InventoryPage").then((m) => ({ default: m.InventoryPage }))
);
const AccountabilityPage = lazy(() =>
  import("./pages/manager/AccountabilityPage").then((m) => ({ default: m.AccountabilityPage }))
);
const MyAccountabilityPage = lazy(() =>
  import("./pages/MyAccountabilityPage").then((m) => ({ default: m.MyAccountabilityPage }))
);

function RouteLoading() {
  return <div className="flex min-h-screen items-center justify-center bg-warm-white text-neutral-500">Loading...</div>;
}

function Protected({ children }: { children: ReactNode }) {
  return (
    <RequireAuth>
      <AppShell>
        <Suspense fallback={<RouteLoading />}>{children}</Suspense>
      </AppShell>
    </RequireAuth>
  );
}

export function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route
            path="/"
            element={
              <Protected>
                <RoleHome />
              </Protected>
            }
          />
          <Route
            path="/tables"
            element={
              <Protected>
                <TablesPage />
              </Protected>
            }
          />
          <Route
            path="/tables/:id"
            element={
              <Protected>
                <TableOrderPage />
              </Protected>
            }
          />
          {/* Online orders. The order screen is the same component as a
              table's — see useOrderTarget — and an online order's bill is
              keyed by session because the ONLINE pseudo-table carries many
              open orders at once. "/online/new" is a static segment, which
              React Router ranks above "/online/:sessionId", so "new" is
              never read as a session id. */}
          <Route
            path="/online"
            element={
              <Protected>
                <OnlineOrdersPage />
              </Protected>
            }
          />
          <Route
            path="/online/new"
            element={
              <Protected>
                <TableOrderPage />
              </Protected>
            }
          />
          <Route
            path="/online/:sessionId"
            element={
              <Protected>
                <TableOrderPage />
              </Protected>
            }
          />
          <Route
            path="/bills/session/:sessionId"
            element={
              <Protected>
                <BillPage />
              </Protected>
            }
          />
          <Route
            path="/bills/:id"
            element={
              <Protected>
                <BillPage />
              </Protected>
            }
          />
          <Route
            path="/manager"
            element={
              <Protected>
                <ManagerDashboardPage />
              </Protected>
            }
          />
          <Route
            path="/manager/menu"
            element={
              <Protected>
                <MenuManagementPage />
              </Protected>
            }
          />
          <Route
            path="/manager/users"
            element={
              <Protected>
                <UserManagementPage />
              </Protected>
            }
          />
          <Route
            path="/manager/cancellations"
            element={
              <Protected>
                <CancellationsPage />
              </Protected>
            }
          />
          <Route
            path="/manager/reports"
            element={
              <Protected>
                <ReportsPage />
              </Protected>
            }
          />
          <Route
            path="/manager/audit"
            element={
              <Protected>
                <AuditLogPage />
              </Protected>
            }
          />
          <Route
            path="/manager/printer"
            element={
              <Protected>
                <PrinterSettingsPage />
              </Protected>
            }
          />
          <Route
            path="/manager/shifts"
            element={
              <Protected>
                <ManagerShiftsPage />
              </Protected>
            }
          />
          <Route
            path="/manager/tables"
            element={
              <Protected>
                <TableManagementPage />
              </Protected>
            }
          />
          <Route
            path="/manager/settings"
            element={
              <Protected>
                <SettingsPage />
              </Protected>
            }
          />
          <Route
            path="/manager/expenses"
            element={
              <Protected>
                <ExpensesPage />
              </Protected>
            }
          />
          <Route
            path="/manager/inventory"
            element={
              <Protected>
                <InventoryPage />
              </Protected>
            }
          />
          <Route
            path="/manager/accountability"
            element={
              <Protected>
                <AccountabilityPage />
              </Protected>
            }
          />
          <Route
            path="/my-accountability"
            element={
              <Protected>
                <MyAccountabilityPage />
              </Protected>
            }
          />
          <Route
            path="/shift"
            element={
              <Protected>
                <ShiftPage />
              </Protected>
            }
          />
          <Route
            path="/sales-today"
            element={
              <Protected>
                <SalesTodayPage />
              </Protected>
            }
          />
          {/* Unmatched paths (stale bookmark, typo) previously rendered a blank
              page — route them home, where auth state decides login vs. role home. */}
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  );
}
