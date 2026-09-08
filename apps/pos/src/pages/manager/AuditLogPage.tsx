import { useState } from "react";
import { Button } from "@bit-bladi/ui";
import { PageContainer } from "../../components/PageContainer";
import { usePageHeader } from "../../lib/PageHeaderContext";
import { useAuditLogQuery } from "../../lib/managerQueries";
import type { AuditLogDto } from "@bit-bladi/types";

export function AuditLogPage() {
  usePageHeader(<h1 className="text-base font-semibold text-neutral-800">Audit Log</h1>);
  const [cursorStack, setCursorStack] = useState<(string | null)[]>([null]);
  const cursor = cursorStack[cursorStack.length - 1] ?? null;
  const page = useAuditLogQuery(cursor);
  const [allItems, setAllItems] = useState<AuditLogDto[]>([]);

  // Append newly-loaded pages rather than replacing, so "Load more" accumulates a running log view.
  const seenIds = new Set(allItems.map((i) => i.id));
  const merged = page.data ? [...allItems, ...page.data.items.filter((i) => !seenIds.has(i.id))] : allItems;

  return (
    <PageContainer wide>
      {page.isLoading && allItems.length === 0 && <p className="text-neutral-500">Loading audit log...</p>}
      {page.isError && (
        <p className="mb-3 rounded-lg bg-red-50 p-4 text-red-700" role="alert">
          Couldn't load the audit log.
        </p>
      )}

      <div className="overflow-x-auto rounded-lg border border-soft-sage bg-white shadow-sm">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-soft-sage text-left text-neutral-500">
              <th className="p-2">When</th>
              <th className="p-2">User</th>
              <th className="p-2">Action</th>
              <th className="p-2">Entity</th>
            </tr>
          </thead>
          <tbody>
            {merged.map((entry) => (
              <tr key={entry.id} className="border-b border-soft-sage/60 last:border-0">
                <td className="p-2 text-neutral-500">{new Date(entry.createdAt).toLocaleString()}</td>
                <td className="p-2">{entry.userName ?? "System"}</td>
                <td className="p-2">{entry.action}</td>
                <td className="p-2 text-neutral-500">{entry.entityType}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {page.data?.nextCursor && (
        <Button
          variant="secondary"
          className="mt-3"
          onClick={() => {
            setAllItems(merged);
            setCursorStack([...cursorStack, page.data!.nextCursor]);
          }}
          disabled={page.isFetching}
        >
          Load more
        </Button>
      )}
    </PageContainer>
  );
}
