import { useState } from "react";
import { Button, StatusBadge } from "@bit-bladi/ui";
import { PRINTER_TYPES, PRINTER_TYPE_MEANING } from "@bit-bladi/types";
import type { PrinterConnectionType, PrinterDto, PrinterType } from "@bit-bladi/types";
import { PageContainer } from "../../components/PageContainer";
import { usePageHeader } from "../../lib/PageHeaderContext";
import { ApiError } from "../../lib/apiClient";
import {
  useCreatePrinterMutation,
  useDeletePrinterMutation,
  usePrintersQuery,
  useTestPrinterMutation,
  useUpdatePrinterMutation,
} from "../../lib/managerQueries";

/**
 * Printers are STATIONS, not people: a printer belongs to the waiter's
 * counter or the cashier's till, and whoever is signed in uses whichever
 * printer is configured for the job they are doing. Nothing here ties a
 * printer to a named member of staff.
 *
 * Each printer holds one role, and the role decides what it prints — see
 * PRINTER_CHAINS in the server's PrinterService for the exact order,
 * summarised for the manager under the role selector.
 *
 * This screen was single-printer until 2026-09-13 ("one-printer mode"): one
 * form, no role, no way to add a second. It is now a list, because the
 * restaurant is putting a printer at the waiter station and another at the
 * cashier's.
 */

function errorText(error: unknown, fallback: string) {
  return error instanceof ApiError ? error.message : fallback;
}

const ROLE_ORDER: PrinterType[] = [...PRINTER_TYPES];

/** How a printer is reached, in one line — what a manager needs to recognise it. */
function connectionSummary(printer: PrinterDto) {
  return printer.connectionType === "WINDOWS"
    ? `USB · ${printer.windowsPrinterName || "no Windows printer name set"}`
    : `Network · ${printer.ip || "no IP set"}:${printer.port}`;
}

/**
 * Add or edit one printer. The same form for both, because the fields are
 * identical and a manager changing a role should not meet a different
 * screen from the one where they set it.
 */
function PrinterForm({
  printer,
  onDone,
}: {
  printer?: PrinterDto;
  onDone: () => void;
}) {
  const createPrinter = useCreatePrinterMutation();
  const updatePrinter = useUpdatePrinterMutation();

  const [name, setName] = useState(printer?.name ?? "");
  const [type, setType] = useState<PrinterType>(printer?.type ?? "ALL");
  const [connectionType, setConnectionType] = useState<PrinterConnectionType>(printer?.connectionType ?? "NETWORK");
  const [ip, setIp] = useState(printer?.ip ?? "");
  const [port, setPort] = useState(String(printer?.port ?? 9100));
  const [windowsPrinterName, setWindowsPrinterName] = useState(printer?.windowsPrinterName ?? "");

  const isValid = name.trim() && (connectionType === "NETWORK" ? ip.trim() && port : windowsPrinterName.trim());
  const saving = createPrinter.isPending || updatePrinter.isPending;
  const error = createPrinter.error ?? updatePrinter.error;

  function handleSave() {
    if (!isValid) return;
    const connection =
      connectionType === "NETWORK"
        ? { connectionType, ip: ip.trim(), port: Number(port) || 9100 }
        : { connectionType, port: 9100, windowsPrinterName: windowsPrinterName.trim() };
    const input = { name: name.trim(), type, ...connection };
    if (printer) updatePrinter.mutate({ id: printer.id, input }, { onSuccess: onDone });
    else createPrinter.mutate(input, { onSuccess: onDone });
  }

  return (
    <div className="rounded-lg border border-soft-sage bg-white p-4 shadow-sm">
      <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-neutral-600">
        {printer ? `Edit ${printer.name}` : "Add a printer"}
      </h2>

      <label className="mb-1 block text-xs font-semibold uppercase tracking-wide text-neutral-500">
        What this printer is for
      </label>
      <select
        value={type}
        onChange={(e) => setType(e.target.value as PrinterType)}
        className="mb-1 min-h-11 w-full rounded-lg border border-soft-sage bg-white px-3 py-2 sm:w-96"
      >
        {ROLE_ORDER.map((role) => (
          <option key={role} value={role}>
            {role} — {PRINTER_TYPE_MEANING[role]}
          </option>
        ))}
      </select>
      <p className="mb-3 text-xs leading-tight text-neutral-500">{PRINTER_TYPE_MEANING[type]}</p>

      <div className="mb-3 flex gap-1 rounded-lg border border-soft-sage bg-warm-white p-1 sm:w-fit">
        {(
          [
            ["NETWORK", "Network (Wi-Fi / Ethernet)"],
            ["WINDOWS", "USB (installed in Windows)"],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            onClick={() => setConnectionType(value)}
            className={`min-h-9 rounded-md px-3 text-sm font-medium transition ${
              connectionType === value ? "bg-sage-green text-white" : "text-neutral-600 hover:bg-soft-sage/40"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        <input
          placeholder="Printer name (e.g. Waiter Station)"
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="min-h-11 rounded-lg border border-soft-sage px-3 py-2"
        />
        {connectionType === "NETWORK" ? (
          <>
            <input
              placeholder="IP address"
              value={ip}
              onChange={(e) => setIp(e.target.value)}
              className="min-h-11 rounded-lg border border-soft-sage px-3 py-2"
            />
            <input
              placeholder="Port"
              type="number"
              value={port}
              onChange={(e) => setPort(e.target.value)}
              className="min-h-11 rounded-lg border border-soft-sage px-3 py-2"
            />
          </>
        ) : (
          <input
            placeholder="Windows printer name (e.g. Xprinter XP-80)"
            value={windowsPrinterName}
            onChange={(e) => setWindowsPrinterName(e.target.value)}
            className="min-h-11 rounded-lg border border-soft-sage px-3 py-2 sm:col-span-2"
          />
        )}
      </div>

      {connectionType === "WINDOWS" && (
        <p className="mt-2 text-xs text-neutral-500">
          Use the exact name Windows shows for it — open <strong>Settings → Bluetooth &amp; devices → Printers &amp;
          scanners</strong>, or right-click the printer in Control Panel and choose Printer properties: the name at
          the top (e.g. &quot;Xprinter XP-80&quot;) is what to type here, spelled and capitalized exactly the same.
        </p>
      )}

      {error != null && (
        <p className="mt-3 text-sm text-red-700" role="alert">
          {errorText(error, "Couldn't save the printer.")}
        </p>
      )}

      <div className="mt-3 flex items-center gap-3">
        <Button variant="primary" onClick={handleSave} disabled={saving || !isValid}>
          {saving ? "Saving..." : printer ? "Save changes" : "Add printer"}
        </Button>
        <button className="text-sm text-neutral-500 underline" onClick={onDone}>
          Cancel
        </button>
      </div>
    </div>
  );
}

function PrinterCard({ printer }: { printer: PrinterDto }) {
  const updatePrinter = useUpdatePrinterMutation();
  const deletePrinter = useDeletePrinterMutation();
  const testPrinter = useTestPrinterMutation();
  const [editing, setEditing] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  if (editing) return <PrinterForm printer={printer} onDone={() => setEditing(false)} />;

  return (
    <div className="rounded-lg border border-soft-sage bg-white p-4 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-neutral-800">{printer.name}</span>
            <span className="rounded-full bg-soft-sage/50 px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide text-neutral-700">
              {printer.type}
            </span>
            <StatusBadge
              status={printer.isEnabled ? "Active" : "Deactivated"}
              tone={printer.isEnabled ? "success" : "neutral"}
            />
          </div>
          <p className="mt-1 text-sm text-neutral-500">{connectionSummary(printer)}</p>
          <p className="text-xs text-neutral-500">Prints: {PRINTER_TYPE_MEANING[printer.type]}</p>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-3 text-sm">
        <button
          className="font-medium text-sage-green underline disabled:text-neutral-300"
          onClick={() => testPrinter.mutate(printer.id)}
          disabled={testPrinter.isPending || !printer.isEnabled}
        >
          {testPrinter.isPending ? "Printing..." : "Test print"}
        </button>
        <button className="font-medium text-neutral-600 underline" onClick={() => setEditing(true)}>
          Edit
        </button>
        <button
          className="font-medium text-neutral-600 underline disabled:text-neutral-300"
          disabled={updatePrinter.isPending}
          onClick={() => updatePrinter.mutate({ id: printer.id, input: { isEnabled: !printer.isEnabled } })}
        >
          {printer.isEnabled ? "Deactivate" : "Reactivate"}
        </button>
        {confirmingDelete ? (
          <span className="inline-flex items-center gap-2">
            <span className="text-xs text-neutral-600">Remove it permanently?</span>
            <button
              className="text-xs font-semibold text-red-700 underline"
              onClick={() => deletePrinter.mutate(printer.id)}
              disabled={deletePrinter.isPending}
            >
              Remove
            </button>
            <button className="text-xs text-neutral-500 underline" onClick={() => setConfirmingDelete(false)}>
              Keep
            </button>
          </span>
        ) : (
          <button className="font-medium text-neutral-500 underline" onClick={() => setConfirmingDelete(true)}>
            Remove
          </button>
        )}
      </div>

      {testPrinter.data && (
        <p className={testPrinter.data.printed ? "mt-2 text-xs text-emerald-700" : "mt-2 text-xs text-red-700"} role="status">
          {testPrinter.data.printed
            ? "Test ticket sent — check the paper."
            : `Couldn't print: ${testPrinter.data.failureReason ?? "the printer didn't respond"}`}
        </p>
      )}
      {[testPrinter.error, updatePrinter.error, deletePrinter.error].map((error, i) =>
        error != null ? (
          <p key={i} className="mt-2 text-sm text-red-700" role="alert">
            {errorText(error, "Couldn't do that.")}
          </p>
        ) : null
      )}
    </div>
  );
}

export function PrinterSettingsPage() {
  usePageHeader(<h1 className="text-base font-semibold text-neutral-800">Printers</h1>);
  const printers = usePrintersQuery();
  const [adding, setAdding] = useState(false);

  const rows = printers.data ?? [];
  const active = rows.filter((p) => p.isEnabled);
  // What each document will actually do, given what is configured right
  // now — so a manager can see the consequence of a role before something
  // silently fails to print mid-service.
  // Walks the CHAIN, not the printer list — the same priority the server
  // applies in selectPrinter. Asking `printers.find(p => chain.includes(
  // p.type))` instead returns whichever printer comes first in the list
  // regardless of role, so an ALL printer configured before a RECEIPT one
  // would have this panel claiming receipts go to the ALL printer while
  // they actually go to the RECEIPT one. A preview that lies about where
  // paper comes out is worse than no preview.
  //
  // `active` is already oldest-first (listPrinters orders by createdAt),
  // which matches the server's tie-break when two printers share a role.
  const takenBy = (chain: PrinterType[]) => {
    for (const role of chain) {
      const match = active.find((p) => p.type === role);
      if (match) return match.name;
    }
    return null;
  };
  const routing: [string, string | null][] = [
    ["Kitchen tickets", takenBy(["KOT", "BILL", "ALL"])],
    ["Waiter bills", takenBy(["BILL", "RECEIPT", "ALL"])],
    ["Payment receipts", takenBy(["RECEIPT", "ALL"])],
    ["Accountability forms", takenBy(["RECEIPT", "ALL"])],
  ];

  return (
    <PageContainer>
      {printers.isLoading && <p className="text-neutral-500">Loading printers...</p>}

      {!printers.isLoading && (
        <div className="space-y-4">
          {rows.length === 0 && (
            <p className="rounded-lg bg-amber-50 p-4 text-sm text-amber-900">
              No printer is configured yet — kitchen tickets, bills and receipts will honestly fail to print until
              one is set up here.
            </p>
          )}

          {rows.map((printer) => (
            <PrinterCard key={printer.id} printer={printer} />
          ))}

          {adding ? (
            <PrinterForm onDone={() => setAdding(false)} />
          ) : (
            <Button variant="secondary" onClick={() => setAdding(true)}>
              Add a printer
            </Button>
          )}

          {rows.length > 0 && (
            <div className="rounded-lg border border-soft-sage bg-white p-4 shadow-sm">
              <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-neutral-600">
                Where each document goes right now
              </h2>
              <ul className="space-y-1 text-sm">
                {routing.map(([document, printerName]) => (
                  <li key={document} className="flex flex-wrap justify-between gap-2">
                    <span className="text-neutral-600">{document}</span>
                    {printerName ? (
                      <span className="font-medium text-neutral-800">{printerName}</span>
                    ) : (
                      <span className="font-semibold text-red-700">no printer — will not print</span>
                    )}
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-xs leading-tight text-neutral-500">
                A document goes to the printer holding its own role; if none does, it falls back — kitchen tickets to
                the BILL printer, bills to the RECEIPT printer, and anything still unclaimed to an ALL printer.
              </p>
            </div>
          )}
        </div>
      )}
    </PageContainer>
  );
}
