import { useEffect, useState } from "react";
import { Button, StatusBadge } from "@bit-bladi/ui";
import type { PrinterConnectionType } from "@bit-bladi/types";
import { PageContainer } from "../../components/PageContainer";
import { usePageHeader } from "../../lib/PageHeaderContext";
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
  usePageHeader(<h1 className="text-base font-semibold text-neutral-800">Printer</h1>);
  const printers = usePrintersQuery();
  const createPrinter = useCreatePrinterMutation();
  const updatePrinter = useUpdatePrinterMutation();

  const printer = printers.data?.[0] ?? null;

  const [name, setName] = useState("");
  const [connectionType, setConnectionType] = useState<PrinterConnectionType>("NETWORK");
  const [ip, setIp] = useState("");
  const [port, setPort] = useState("9100");
  const [windowsPrinterName, setWindowsPrinterName] = useState("");

  useEffect(() => {
    if (printer) {
      setName(printer.name);
      setConnectionType(printer.connectionType);
      setIp(printer.ip ?? "");
      setPort(String(printer.port));
      setWindowsPrinterName(printer.windowsPrinterName ?? "");
    }
  }, [printer]);

  const isValid =
    name.trim() &&
    (connectionType === "NETWORK" ? ip.trim() && port : windowsPrinterName.trim());

  function handleSave() {
    if (!isValid) return;
    const input =
      connectionType === "NETWORK"
        ? { name: name.trim(), connectionType, ip: ip.trim(), port: Number(port) || 9100 }
        : { name: name.trim(), connectionType, port: 9100, windowsPrinterName: windowsPrinterName.trim() };
    if (printer) {
      updatePrinter.mutate({ id: printer.id, input });
    } else {
      createPrinter.mutate({ ...input, type: "ALL" });
    }
  }

  const saving = createPrinter.isPending || updatePrinter.isPending;
  const error = createPrinter.error ?? updatePrinter.error;

  return (
    <PageContainer>
      {printers.isLoading && <p className="text-neutral-500">Loading printer settings...</p>}

      {!printers.isLoading && (
        <div className="rounded-lg border border-soft-sage bg-white shadow-sm p-4">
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

          <div className="mb-3 flex gap-1 rounded-lg border border-soft-sage bg-warm-white p-1 sm:w-fit">
            <button
              onClick={() => setConnectionType("NETWORK")}
              className={`min-h-9 rounded-md px-3 text-sm font-medium transition ${
                connectionType === "NETWORK" ? "bg-sage-green text-white" : "text-neutral-600 hover:bg-soft-sage/40"
              }`}
            >
              Network (Wi-Fi / Ethernet)
            </button>
            <button
              onClick={() => setConnectionType("WINDOWS")}
              className={`min-h-9 rounded-md px-3 text-sm font-medium transition ${
                connectionType === "WINDOWS" ? "bg-sage-green text-white" : "text-neutral-600 hover:bg-soft-sage/40"
              }`}
            >
              USB (installed in Windows)
            </button>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <input
              placeholder="Printer name"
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
              Use the exact name Windows shows for it — open <strong>Settings → Bluetooth & devices → Printers &
              scanners</strong>, or right-click the printer in Control Panel and choose Printer properties: the
              name at the top (e.g. "Xprinter XP-80") is what to type here, spelled and capitalized exactly the
              same.
            </p>
          )}

          <Button variant="primary" className="mt-3" onClick={handleSave} disabled={saving || !isValid}>
            {saving ? "Saving..." : printer ? "Save changes" : "Add printer"}
          </Button>
        </div>
      )}
    </PageContainer>
  );
}
