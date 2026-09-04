import { useEffect, useState } from "react";
import { Button, StatusBadge } from "@bit-bladi/ui";
import { ManagerLayout } from "../../components/ManagerLayout";
import { ApiError } from "../../lib/apiClient";
import { useCreatePrinterMutation, usePrintersQuery, useUpdatePrinterMutation } from "../../lib/managerQueries";

/**
 * One-printer-mode (§ printer architecture): the restaurant has a single
 * physical printer that takes both KOT and RECEIPT jobs, so this screen
 * intentionally has no "type" selector or multi-printer list — it just
 * shows/edits that one destination. A second, dedicated printer can be
 * added later (see printerService.createPrinter) without redesigning this
 * page; it would just start showing a second card.
 */
export function PrinterSettingsPage() {
  const printers = usePrintersQuery();
  const createPrinter = useCreatePrinterMutation();
  const updatePrinter = useUpdatePrinterMutation();

  const printer = printers.data?.[0] ?? null;

  const [name, setName] = useState("");
  const [ip, setIp] = useState("");
  const [port, setPort] = useState("9100");

  useEffect(() => {
    if (printer) {
      setName(printer.name);
      setIp(printer.ip);
      setPort(String(printer.port));
    }
  }, [printer]);

  function handleSave() {
    if (!name.trim() || !ip.trim() || !port) return;
    const input = { name: name.trim(), ip: ip.trim(), port: Number(port) };
    if (printer) {
      updatePrinter.mutate({ id: printer.id, input });
    } else {
      createPrinter.mutate({ ...input, type: "ALL" });
    }
  }

  const saving = createPrinter.isPending || updatePrinter.isPending;
  const error = createPrinter.error ?? updatePrinter.error;

  return (
    <ManagerLayout>
      <h1 className="mb-4 text-lg font-semibold text-neutral-800">Printer</h1>

      {printers.isLoading && <p className="text-neutral-500">Loading printer settings...</p>}

      {!printers.isLoading && (
        <div className="rounded-lg border border-soft-sage bg-white p-4">
          {printer && (
            <div className="mb-4 flex items-center justify-between">
              <p className="text-sm text-neutral-500">
                This one printer handles both Kitchen Order Tickets and customer receipts.
              </p>
              <div className="flex items-center gap-2">
                <StatusBadge
                  status={printer.isEnabled ? "Enabled" : "Disabled"}
                  tone={printer.isEnabled ? "success" : "neutral"}
                />
                <button
                  className="text-sm text-sage-green underline disabled:text-neutral-300"
                  disabled={updatePrinter.isPending}
                  onClick={() => updatePrinter.mutate({ id: printer.id, input: { isEnabled: !printer.isEnabled } })}
                >
                  {printer.isEnabled ? "Disable" : "Enable"}
                </button>
              </div>
            </div>
          )}

          {!printer && (
            <p className="mb-4 text-sm text-neutral-500">
              No printer is configured yet — KOTs and receipts will honestly fail to print until one is set up
              here.
            </p>
          )}

          {error && (
            <p className="mb-3 text-sm text-red-700" role="alert">
              {error instanceof ApiError ? error.message : "Couldn't save the printer."}
            </p>
          )}

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <input
              placeholder="Printer name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="min-h-11 rounded-lg border border-soft-sage px-3 py-2"
            />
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
          </div>

          <Button variant="primary" className="mt-3" onClick={handleSave} disabled={saving}>
            {saving ? "Saving..." : printer ? "Save changes" : "Add printer"}
          </Button>
        </div>
      )}
    </ManagerLayout>
  );
}
