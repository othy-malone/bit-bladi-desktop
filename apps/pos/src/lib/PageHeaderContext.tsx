import { createContext, useContext, useEffect, useLayoutEffect, useState } from "react";
import type { ReactNode } from "react";

/**
 * Split into two contexts (content vs. the setter) rather than one bundled
 * `{ content, setContent }` value — see usePageHeader below for why this
 * split is load-bearing, not just tidiness.
 */
const PageHeaderContentContext = createContext<ReactNode>(undefined);
const PageHeaderSetterContext = createContext<((node: ReactNode) => void) | undefined>(undefined);

// eslint-disable-next-line react-refresh/only-export-components -- context + hook + a tiny setter hook are intentionally colocated
export function PageHeaderProvider({ children }: { children: ReactNode }) {
  const [content, setContent] = useState<ReactNode>(null);
  return (
    <PageHeaderSetterContext.Provider value={setContent}>
      <PageHeaderContentContext.Provider value={content}>{children}</PageHeaderContentContext.Provider>
    </PageHeaderSetterContext.Provider>
  );
}

/** AppShell's TopBar only — reads the current header content. */
export function usePageHeaderValue() {
  const content = useContext(PageHeaderContentContext);
  if (content === undefined) throw new Error("usePageHeaderValue must be used within a PageHeaderProvider");
  return { content };
}

/**
 * Lets a page set what AppShell's top bar shows (a breadcrumb, a table
 * number + status badge, whatever that specific screen needs) without each
 * page rendering its own full header — AppShell owns the one persistent top
 * bar (and the sidebar), a page just supplies its slice of it.
 *
 * Reads only the setter context, never the content context — that split is
 * what makes this safe. `content` and `setContent` used to travel together
 * in one context value, which made every page calling this hook a
 * subscriber to `content` itself (since reading the bundled value pulls in
 * both fields). Combined with the effect below having no dependency array
 * (deliberate — `node` is a fresh JSX element every render, so a dep array
 * would never skip a run anyway), that meant: page renders -> effect calls
 * setContent(node) -> content state changes -> the page re-renders because
 * it's subscribed to content -> effect fires again -> setContent(node)
 * again -> forever. That produced a real "Maximum update depth exceeded" on
 * every single route, not a hypothetical — reproduced live in-browser
 * before this fix. `setContent` from useState is referentially stable
 * across renders, so a context whose value is just that stable function
 * never changes identity, and reading only it here means this hook's own
 * effect no longer causes the page to re-render itself.
 */
export function usePageHeader(node: ReactNode) {
  const setContent = useContext(PageHeaderSetterContext);
  if (!setContent) throw new Error("usePageHeader must be used within a PageHeaderProvider");
  useLayoutEffect(() => {
    setContent(node);
  });
  // Clearing only belongs on a genuine unmount (route change away from this
  // page) — a separate effect with a stable dep array is the only way to
  // get "only on unmount" cleanup semantics in React.
  useEffect(() => () => setContent(null), [setContent]);
}
