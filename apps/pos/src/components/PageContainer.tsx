import type { ReactNode } from "react";

/**
 * Shared content padding/width for pages living inside AppShell — replaces
 * ManagerLayout's old `<main>` wrapper now that navigation itself moved to
 * the sidebar (§ product decision 2026-09-09). Keeps every page's content
 * column the same width/gutters instead of each one picking its own.
 */
export function PageContainer({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  return (
    <div className={`mx-auto px-6 py-6 print:max-w-none print:px-0 ${wide ? "max-w-6xl" : "max-w-4xl"}`}>
      {children}
    </div>
  );
}
