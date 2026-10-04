import type { ReactNode } from "react";
import { NavLink, useNavigate } from "react-router-dom";
import { hasPermission, staffRoleLabel } from "@bit-bladi/types";
import type { Permission, Role } from "@bit-bladi/types";
import { useAuth } from "../lib/AuthContext";
import { PageHeaderProvider, usePageHeaderValue } from "../lib/PageHeaderContext";
import { BackupAlert, BusinessDayBanner } from "./StatusBanners";
import { IdleLogout } from "./IdleLogout";

/**
 * One consistent icon-only left rail + top bar for every authenticated
 * screen (§ product decision 2026-09-09 — replaces the previous pattern of
 * each page rendering its own StaffHeader/ManagerLayout top bar). A page
 * supplies its own top-bar content (a breadcrumb, a table number + status
 * badge, whatever it needs) via `usePageHeader()` instead of rendering a
 * header itself — this component owns the one persistent chrome around it.
 */
function icon(paths: ReactNode) {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      {paths}
    </svg>
  );
}

const ICONS = {
  tables: icon(<><rect x="3" y="3" width="8" height="8" rx="1.5" /><rect x="13" y="3" width="8" height="8" rx="1.5" /><rect x="3" y="13" width="8" height="8" rx="1.5" /><rect x="13" y="13" width="8" height="8" rx="1.5" /></>),
  dashboard: icon(<><path d="M3 13h4v8H3z" /><path d="M10 3h4v18h-4z" /><path d="M17 8h4v13h-4z" /></>),
  menu: icon(<><path d="M6 3v18M6 3c3 0 3 3 0 6M18 3v7a3 3 0 01-6 0V3M15 3v18" /></>),
  users: icon(<><circle cx="9" cy="8" r="3.2" /><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6" /><circle cx="17" cy="8" r="2.6" /><path d="M15.5 14.2c2.6.4 4.5 2.7 4.5 5.8" /></>),
  cancellations: icon(<><circle cx="12" cy="12" r="9" /><path d="M9 9l6 6M15 9l-6 6" /></>),
  reports: icon(<><path d="M4 20V10M11 20V4M18 20v-7" /></>),
  audit: icon(<><path d="M6 3h9l5 5v13a1 1 0 01-1 1H6a1 1 0 01-1-1V4a1 1 0 011-1z" /><path d="M14 3v5h5" /><path d="M8 13h8M8 17h5" /></>),
  printer: icon(<><path d="M6 9V4a1 1 0 011-1h10a1 1 0 011 1v5" /><rect x="4" y="9" width="16" height="8" rx="1.5" /><path d="M7 14h10v7H7z" /></>),
  shifts: icon(<><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3.5 2" /></>),
  floorPlan: icon(<><rect x="3" y="3" width="18" height="18" rx="2" /><path d="M3 9h18M9 9v12" /></>),
  settings: icon(<><circle cx="12" cy="12" r="3" /><path d="M12 3v2.2M12 18.8V21M4.9 4.9l1.6 1.6M17.5 17.5l1.6 1.6M3 12h2.2M18.8 12H21M4.9 19.1l1.6-1.6M17.5 6.5l1.6-1.6" /></>),
  expenses: icon(<><rect x="2" y="6" width="20" height="13" rx="2" /><path d="M2 10h20" /><circle cx="7" cy="14.5" r="1.4" /></>),
  inventory: icon(<><path d="M3 8l9-5 9 5-9 5-9-5Z" /><path d="M3 8v8l9 5 9-5V8" /><path d="M12 13v8" /></>),
  myShift: icon(<><rect x="3" y="7" width="18" height="14" rx="2" /><path d="M8 7V4h8v3" /><path d="M3 12h18" /></>),
  salesToday: icon(<><path d="M4 19h16" /><path d="M7 19v-6M12 19V8M17 19v-9" /></>),
  accountability: icon(<><path d="M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6l8-3z" /><path d="M9 12l2 2 4-4" /></>),
  logout: icon(<><path d="M9 3H5a1 1 0 00-1 1v16a1 1 0 001 1h4" /><path d="M15 16l4-4-4-4" /><path d="M19 12H9" /></>),
} as const;

interface NavItem {
  to: string;
  label: string;
  iconKey: keyof typeof ICONS;
  permission?: Permission;
  ownerOnly?: boolean;
  roles?: Role[];
  end?: boolean;
}

const NAV_ITEMS: NavItem[] = [
  { to: "/tables", label: "Tables", iconKey: "tables", end: true },
  { to: "/manager", label: "Dashboard", iconKey: "dashboard", permission: "VIEW_REPORTS", end: true },
  { to: "/manager/menu", label: "Menu", iconKey: "menu", permission: "MANAGE_MENU" },
  { to: "/manager/users", label: "Users", iconKey: "users", permission: "MANAGE_USERS" },
  { to: "/manager/cancellations", label: "Cancellations", iconKey: "cancellations", permission: "DECIDE_CANCELLATION" },
  { to: "/manager/reports", label: "Reports", iconKey: "reports", permission: "VIEW_REPORTS" },
  { to: "/manager/audit", label: "Audit Log", iconKey: "audit", permission: "VIEW_REPORTS" },
  { to: "/manager/printer", label: "Printer", iconKey: "printer", permission: "MANAGE_PRINTERS" },
  { to: "/manager/shifts", label: "Shifts", iconKey: "shifts", permission: "VIEW_REPORTS" },
  { to: "/manager/accountability", label: "Accountability", iconKey: "accountability", permission: "REVIEW_DISCREPANCY" },
  { to: "/manager/tables", label: "Manage Tables", iconKey: "floorPlan", ownerOnly: true },
  { to: "/manager/expenses", label: "Expenses", iconKey: "expenses", permission: "MANAGE_EXPENSES" },
  { to: "/manager/inventory", label: "Inventory", iconKey: "inventory", permission: "MANAGE_INVENTORY" },
  { to: "/manager/settings", label: "Settings", iconKey: "settings", permission: "MANAGE_SETTINGS" },
  { to: "/shift", label: "My Shift", iconKey: "myShift", roles: ["CASHIER"] },
  { to: "/sales-today", label: "Sales Today", iconKey: "salesToday", roles: ["CASHIER"] },
  { to: "/my-accountability", label: "My Accountability", iconKey: "accountability", roles: ["WAITER", "CASHIER"] },
];

function SidebarRail() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();

  const items = NAV_ITEMS.filter((item) => {
    if (item.ownerOnly) return user?.role === "OWNER";
    if (item.roles) return user ? item.roles.includes(user.role) : false;
    if (item.permission) return hasPermission(user?.role, item.permission);
    return true;
  });

  return (
    <nav className="flex h-full w-[76px] shrink-0 flex-col items-center border-r border-soft-sage bg-white py-4 print:hidden">
      <div
        className="mb-4 flex h-10 w-10 items-center justify-center rounded-xl bg-sage-green text-sm font-bold text-white"
        title="Bit Bladi"
      >
        BB
      </div>

      <div className="flex min-h-0 flex-1 flex-col items-center gap-1 overflow-y-auto px-2 py-1">
        {items.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.end}
            title={item.label}
            aria-label={item.label}
            className={({ isActive }) =>
              `flex h-11 w-11 shrink-0 items-center justify-center rounded-xl transition ${
                isActive
                  ? "bg-sage-green text-white shadow-sm"
                  : "text-neutral-500 hover:bg-soft-sage/30 hover:text-sage-green"
              }`
            }
          >
            {ICONS[item.iconKey]}
          </NavLink>
        ))}
      </div>

      <button
        title="Log out"
        aria-label="Log out"
        onClick={() => {
          // Mirrors StaffHeader's original ordering: navigate to a clean
          // /login *before* clearing the session, so RequireAuth never gets
          // a chance to stash this page as state.from (see LoginPage's
          // canReturnToPath) — an explicit log out should always land the
          // next login on their own role home, not wherever this was.
          navigate("/login", { replace: true });
          logout();
        }}
        className="mt-2 flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-neutral-400 transition hover:bg-red-50 hover:text-red-600"
      >
        {ICONS.logout}
      </button>
    </nav>
  );
}

function TopBar() {
  const { user } = useAuth();
  const { content } = usePageHeaderValue();
  const initials = (user?.name ?? "?")
    .split(" ")
    .map((p) => p[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();

  return (
    <header className="flex min-h-16 items-center gap-3 border-b border-soft-sage bg-white px-5 print:hidden">
      <div className="flex min-w-0 flex-1 items-center gap-3">{content}</div>
      <div className="flex shrink-0 items-center gap-2.5 pl-3">
        <div className="flex h-9 w-9 items-center justify-center rounded-full bg-blush text-xs font-semibold text-burgundy">
          {initials}
        </div>
        <div className="leading-tight">
          <div className="text-sm font-medium text-neutral-800">{user?.name}</div>
          <div className="text-xs text-neutral-500">{user ? staffRoleLabel(user.role, user.title) : null}</div>
        </div>
      </div>
    </header>
  );
}

function AppShellInner({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-screen w-full overflow-hidden bg-warm-white print:block print:h-auto print:overflow-visible">
      <SidebarRail />
      <div className="flex min-w-0 flex-1 flex-col print:block">
        <TopBar />
        <div className="print:hidden">
          <BusinessDayBanner />
          <BackupAlert />
        </div>
        <main className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable] print:h-auto print:overflow-visible">
          {children}
        </main>
      </div>
      <IdleLogout />
    </div>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  return (
    <PageHeaderProvider>
      <AppShellInner>{children}</AppShellInner>
    </PageHeaderProvider>
  );
}
