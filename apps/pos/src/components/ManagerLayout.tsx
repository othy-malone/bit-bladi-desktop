import type { ReactNode } from "react";
import { NavLink } from "react-router-dom";
import { StaffHeader } from "./StaffHeader";
import { useAuth } from "../lib/AuthContext";

const TABS = [
  { to: "/manager", label: "Dashboard", end: true },
  { to: "/manager/menu", label: "Menu" },
  { to: "/manager/users", label: "Users" },
  { to: "/manager/cancellations", label: "Cancellations" },
  { to: "/manager/reports", label: "Reports" },
  { to: "/manager/audit", label: "Audit Log" },
  { to: "/manager/printer", label: "Printer" },
  { to: "/manager/shifts", label: "Shifts" },
  { to: "/tables", label: "Tables" },
  // Adding/removing tables (the floor plan) is owner-only (§ narrower than
  // the other manager tabs) — hidden from a plain MANAGER; the backend
  // enforces this too (ROLE_PERMISSIONS.MANAGE_TABLES), this is just UX.
  { to: "/manager/tables", label: "Manage Tables", ownerOnly: true },
];

export function ManagerLayout({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const visibleTabs = TABS.filter((tab) => !tab.ownerOnly || user?.role === "OWNER");

  return (
    <div className="min-h-screen bg-warm-white">
      <StaffHeader />
      <nav className="flex gap-1 overflow-x-auto border-b border-soft-sage bg-white px-4">
        {visibleTabs.map((tab) => (
          <NavLink
            key={tab.to}
            to={tab.to}
            end={tab.end}
            className={({ isActive }) =>
              `whitespace-nowrap border-b-2 px-3 py-3 text-sm font-medium ${
                isActive
                  ? "border-sage-green text-sage-green"
                  : "border-transparent text-neutral-500 hover:text-neutral-800"
              }`
            }
          >
            {tab.label}
          </NavLink>
        ))}
      </nav>
      <main className="mx-auto max-w-4xl px-4 py-6">{children}</main>
    </div>
  );
}
