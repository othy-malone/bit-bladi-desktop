import { lazy } from "react";
import { useAuth } from "../lib/AuthContext";

// Lazy so a given role only downloads the chunk for the screen it actually
// lands on — this component itself must never eagerly import all screens.
const TablesPage = lazy(() => import("../pages/TablesPage").then((m) => ({ default: m.TablesPage })));
const ManagerDashboardPage = lazy(() =>
  import("../pages/manager/ManagerDashboardPage").then((m) => ({ default: m.ManagerDashboardPage }))
);

/** Routes each role to its home screen. There is no kitchen role (§7). */
export function RoleHome() {
  const { user } = useAuth();

  if (user?.role === "MANAGER" || user?.role === "OWNER") {
    return <ManagerDashboardPage />;
  }

  // WAITER/CASHIER start from the tables grid; TablesPage decides whether
  // tapping a table opens order entry or billing.
  return <TablesPage />;
}
