import { useEffect, useRef, useState } from "react";
import { Button } from "@bit-bladi/ui";
import type { BackupRunDto, ReceiptPriceMode } from "@bit-bladi/types";
import { PageContainer } from "../../components/PageContainer";
import { usePageHeader } from "../../lib/PageHeaderContext";
import { ApiError } from "../../lib/apiClient";
import {
  useBackupStatusQuery,
  useBackupsQuery,
  useCreateBackupMutation,
  useRestaurantSettingsQuery,
  useUpdateSettingsMutation,
} from "../../lib/managerQueries";

const DAYS = [
  { key: "mon", label: "Monday" },
  { key: "tue", label: "Tuesday" },
  { key: "wed", label: "Wednesday" },
  { key: "thu", label: "Thursday" },
  { key: "fri", label: "Friday" },
  { key: "sat", label: "Saturday" },
  { key: "sun", label: "Sunday" },
] as const;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function RestaurantInfoSection() {
  const settings = useRestaurantSettingsQuery();
  const updateSettings = useUpdateSettingsMutation();

  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [address, setAddress] = useState("");
  const [hours, setHours] = useState<Record<string, string>>({});
  const [instagram, setInstagram] = useState("");
  const [facebook, setFacebook] = useState("");
  const [kotShowLogo, setKotShowLogo] = useState(false);
  const [receiptPriceMode, setReceiptPriceMode] = useState<ReceiptPriceMode>("LINE_TOTAL");
  const [savedJustNow, setSavedJustNow] = useState(false);

  // Only ever pulls the form's starting values from the server once — after
  // that, this form is the source of truth for what's on screen (same
  // reasoning as BillPage's amount field: re-syncing on every background
  // refetch would clobber whatever the manager is in the middle of typing).
  const hasInitialized = useRef(false);
  useEffect(() => {
    if (hasInitialized.current || !settings.data) return;
    hasInitialized.current = true;
    setName(settings.data.name);
    setPhone(settings.data.phone);
    setAddress(settings.data.address);
    setHours(settings.data.hours);
    setInstagram(settings.data.socials.instagram ?? "");
    setFacebook(settings.data.socials.facebook ?? "");
    setKotShowLogo(settings.data.kotShowLogo);
    setReceiptPriceMode(settings.data.receiptPriceMode);
  }, [settings.data]);

  function handleSave() {
    setSavedJustNow(false);
    updateSettings.mutate(
      {
        name: name.trim(),
        phone: phone.trim(),
        address: address.trim(),
        hours,
        socials: { instagram: instagram.trim(), facebook: facebook.trim() },
        kotShowLogo,
        receiptPriceMode,
      },
      { onSuccess: () => setSavedJustNow(true) }
    );
  }

  if (settings.isLoading) {
    return <p className="text-neutral-500">Loading restaurant info...</p>;
  }

  return (
    <div className="rounded-lg border border-soft-sage bg-white shadow-sm p-4">
      <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-neutral-500">Restaurant Info</h2>
      <p className="mb-3 text-xs text-neutral-500">
        Shown on printed receipts and reports.
      </p>

      {updateSettings.isError && (
        <p className="mb-3 rounded-md bg-red-50 p-3 text-sm text-red-700" role="alert">
          {updateSettings.error instanceof ApiError ? updateSettings.error.message : "Couldn't save."}
        </p>
      )}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="block">
          <span className="mb-1 block text-sm font-medium text-neutral-700">Name</span>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="min-h-11 w-full rounded-lg border border-soft-sage px-3 py-2 focus:outline-none focus:ring-2 focus:ring-sage-green"
          />
        </label>
        <label className="block">
          <span className="mb-1 block text-sm font-medium text-neutral-700">Phone</span>
          <input
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            className="min-h-11 w-full rounded-lg border border-soft-sage px-3 py-2 focus:outline-none focus:ring-2 focus:ring-sage-green"
          />
        </label>
        <label className="block sm:col-span-2">
          <span className="mb-1 block text-sm font-medium text-neutral-700">Address</span>
          <input
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            className="min-h-11 w-full rounded-lg border border-soft-sage px-3 py-2 focus:outline-none focus:ring-2 focus:ring-sage-green"
          />
        </label>
        <label className="block">
          <span className="mb-1 block text-sm font-medium text-neutral-700">Instagram</span>
          <input
            value={instagram}
            onChange={(e) => setInstagram(e.target.value)}
            placeholder="@yourrestaurant"
            className="min-h-11 w-full rounded-lg border border-soft-sage px-3 py-2 focus:outline-none focus:ring-2 focus:ring-sage-green"
          />
        </label>
        <label className="block">
          <span className="mb-1 block text-sm font-medium text-neutral-700">Facebook</span>
          <input
            value={facebook}
            onChange={(e) => setFacebook(e.target.value)}
            className="min-h-11 w-full rounded-lg border border-soft-sage px-3 py-2 focus:outline-none focus:ring-2 focus:ring-sage-green"
          />
        </label>
      </div>

      <h3 className="mb-2 mt-4 text-xs font-semibold uppercase tracking-wide text-neutral-400">
        Printed Receipt, Bill &amp; KOT
      </h3>
      <p className="mb-2 text-xs text-neutral-500">
        The phone number above prints under the name on every receipt, bill and KOT (left off while empty).
      </p>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="block">
          <span className="mb-1 block text-sm font-medium text-neutral-700">Price column on receipt &amp; bill</span>
          <select
            value={receiptPriceMode}
            onChange={(e) => setReceiptPriceMode(e.target.value as ReceiptPriceMode)}
            className="min-h-11 w-full rounded-lg border border-soft-sage bg-white px-3 py-2 focus:outline-none focus:ring-2 focus:ring-sage-green"
          >
            <option value="LINE_TOTAL">Line total (Qty × price)</option>
            <option value="UNIT_PRICE">Unit price</option>
          </select>
        </label>
        <label className="flex min-h-11 items-center gap-2 self-end">
          <input
            type="checkbox"
            checked={kotShowLogo}
            onChange={(e) => setKotShowLogo(e.target.checked)}
            className="h-5 w-5 accent-sage-green"
          />
          <span className="text-sm text-neutral-700">Print the logo on KOTs</span>
        </label>
      </div>

      <h3 className="mb-2 mt-4 text-xs font-semibold uppercase tracking-wide text-neutral-400">
        Opening Hours
      </h3>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {DAYS.map((day) => (
          <label key={day.key} className="flex items-center gap-2">
            <span className="w-24 shrink-0 text-sm text-neutral-600">{day.label}</span>
            <input
              value={hours[day.key] ?? ""}
              onChange={(e) => setHours((prev) => ({ ...prev, [day.key]: e.target.value }))}
              placeholder="e.g. 10:00-22:00 or Closed"
              className="min-h-9 w-full rounded-md border border-soft-sage px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-sage-green"
            />
          </label>
        ))}
      </div>

      <div className="mt-4 flex items-center gap-3">
        <Button onClick={handleSave} disabled={updateSettings.isPending}>
          {updateSettings.isPending ? "Saving..." : "Save Changes"}
        </Button>
        {savedJustNow && !updateSettings.isPending && (
          <span className="text-sm text-emerald-700">Saved.</span>
        )}
      </div>
    </div>
  );
}

const TRIGGER_LABEL: Record<BackupRunDto["trigger"], string> = {
  SCHEDULED: "automatic",
  MANUAL: "Backup Now",
  DAY_CLOSE: "day close",
};

function BackupsSection() {
  const status = useBackupStatusQuery();
  const backups = useBackupsQuery();
  const createBackup = useCreateBackupMutation();
  const updateSettings = useUpdateSettingsMutation();
  // null = not edited yet, so the saved folder shows once the status loads.
  const [copyDir, setCopyDir] = useState<string | null>(null);
  const s = status.data;
  const shownCopyDir = copyDir ?? s?.copyDir ?? "";
  const lastFailedAfterSuccess =
    s?.lastFailure && (!s.lastSuccess || s.lastFailure.startedAt > s.lastSuccess.startedAt) ? s.lastFailure : null;

  return (
    <div className="mt-6 rounded-lg border border-soft-sage bg-white shadow-sm p-4">
      <h2 className="mb-1 text-sm font-semibold uppercase tracking-wide text-neutral-500">Backups</h2>
      <p className="mb-3 text-xs text-neutral-500">
        A backup is made automatically once a day while the POS is running, and every time the business day is
        closed. Each one is checked for damage before it is kept. You can also make one right now.
      </p>

      {s &&
        (s.isOverdue ? (
          <p className="mb-3 rounded-md bg-red-50 p-3 text-sm font-medium text-red-700" role="alert">
            No successful backup in over a day. Press Backup Now, and check the reason below if it fails.
          </p>
        ) : (
          s.lastSuccess && (
            <p className="mb-3 rounded-md bg-emerald-50 p-3 text-sm text-emerald-800">
              Last good backup: {new Date(s.lastSuccess.finishedAt ?? s.lastSuccess.startedAt).toLocaleString()}
              {s.lastSuccess.sizeBytes !== null && ` · ${formatBytes(s.lastSuccess.sizeBytes)}`} · checked OK (
              {TRIGGER_LABEL[s.lastSuccess.trigger]})
            </p>
          )
        ))}
      {lastFailedAfterSuccess && (
        <p className="mb-3 rounded-md bg-amber-50 p-3 text-sm text-amber-800" role="alert">
          The last backup attempt ({new Date(lastFailedAfterSuccess.startedAt).toLocaleString()}) failed:{" "}
          {lastFailedAfterSuccess.error ?? "unknown reason"}
        </p>
      )}
      {s?.lastSuccess?.copyStatus === "FAILED" && (
        <p className="mb-3 rounded-md bg-red-50 p-3 text-sm text-red-700" role="alert">
          The last backup could not be copied to {s.copyDir}: {s.lastSuccess.copyError}. Check the USB drive is
          plugged in, or the folder can be reached.
        </p>
      )}
      {s && !s.copyDir && (
        <p className="mb-3 rounded-md bg-amber-50 p-3 text-sm text-amber-800">
          Backups are only on this computer. If its hard drive dies, they go with it. Set a folder on a USB drive,
          a network share or a cloud-synced folder below.
        </p>
      )}

      <label className="block text-sm font-medium text-neutral-700">
        Also copy every backup to this folder
        <div className="mt-1 flex flex-wrap gap-2">
          <input
            value={shownCopyDir}
            onChange={(e) => setCopyDir(e.target.value)}
            placeholder="e.g. E:\BitBladiBackups"
            className="min-h-11 min-w-0 flex-1 rounded-lg border border-soft-sage px-3 py-2 focus:outline-none focus:ring-2 focus:ring-sage-green"
          />
          <Button
            variant="secondary"
            disabled={updateSettings.isPending || shownCopyDir.trim() === (s?.copyDir ?? "")}
            onClick={() =>
              updateSettings.mutate({ backupCopyDir: shownCopyDir.trim() }, { onSuccess: () => setCopyDir(null) })
            }
          >
            {updateSettings.isPending ? "Saving..." : "Save folder"}
          </Button>
        </div>
      </label>
      {updateSettings.isError && (
        <p className="mt-2 text-sm text-red-700" role="alert">
          {updateSettings.error instanceof ApiError ? updateSettings.error.message : "Couldn't save the folder."}
        </p>
      )}

      {createBackup.isError && (
        <p className="mt-3 rounded-md bg-red-50 p-3 text-sm text-red-700" role="alert">
          {createBackup.error instanceof ApiError ? createBackup.error.message : "Couldn't create a backup."}
        </p>
      )}

      <Button className="mt-3" onClick={() => createBackup.mutate()} disabled={createBackup.isPending} variant="secondary">
        {createBackup.isPending ? "Backing up..." : "Backup Now"}
      </Button>

      <div className="mt-4">
        {backups.isLoading && <p className="text-sm text-neutral-500">Loading backups...</p>}
        {backups.data && backups.data.length === 0 && <p className="text-sm text-neutral-500">No backups yet.</p>}
        {backups.data && backups.data.length > 0 && (
          <ul className="divide-y divide-soft-sage/60 text-sm">
            {backups.data.slice(0, 10).map((backup) => (
              <li key={backup.fileName} className="flex items-center justify-between py-2">
                <span className="text-neutral-700">{new Date(backup.createdAt).toLocaleString()}</span>
                <span className="text-neutral-400">{formatBytes(backup.sizeBytes)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <p className="mt-4 text-xs text-neutral-400">
        On this computer, backups are kept in {s?.localDir ?? "the app's data folder"}. The newest{" "}
        {s?.retentionCount ?? 30} are kept in each place. To restore one, follow "Restoring a backup" in
        docs/OPERATIONS.md, and never copy a backup over the live database while the POS is open.
      </p>
    </div>
  );
}

/** Shared-terminal sign-out and the business-day warning — both apply to every screen. */
function TerminalSection() {
  const settings = useRestaurantSettingsQuery();
  const updateSettings = useUpdateSettingsMutation();
  const [idle, setIdle] = useState<string | null>(null);
  const [warn, setWarn] = useState<string | null>(null);
  const idleValue = idle ?? String(settings.data?.idleLogoutMinutes ?? 15);
  const warnValue = warn ?? String(settings.data?.businessDayWarnHours ?? 18);
  const idleOk = /^\d+$/.test(idleValue) && Number(idleValue) >= 1 && Number(idleValue) <= 240;
  const warnOk = /^\d+$/.test(warnValue) && Number(warnValue) >= 1 && Number(warnValue) <= 72;

  return (
    <div className="mt-6 rounded-lg border border-soft-sage bg-white shadow-sm p-4">
      <h2 className="mb-1 text-sm font-semibold uppercase tracking-wide text-neutral-500">
        Shared terminal &amp; business day
      </h2>
      <div className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="block text-sm font-medium text-neutral-700">
          Sign out after this many idle minutes
          <input
            inputMode="numeric"
            value={idleValue}
            onChange={(e) => setIdle(e.target.value.replace(/\D/g, ""))}
            className="mt-1 min-h-11 w-full rounded-lg border border-soft-sage px-3 py-2"
          />
          <span className="mt-1 block text-xs font-normal text-neutral-500">
            1 to 240. A warning appears a minute before, and nobody is signed out in the middle of a payment or order.
          </span>
        </label>
        <label className="block text-sm font-medium text-neutral-700">
          Warn when the business day has been open longer than (hours)
          <input
            inputMode="numeric"
            value={warnValue}
            onChange={(e) => setWarn(e.target.value.replace(/\D/g, ""))}
            className="mt-1 min-h-11 w-full rounded-lg border border-soft-sage px-3 py-2"
          />
          <span className="mt-1 block text-xs font-normal text-neutral-500">1 to 72. Every screen shows the warning.</span>
        </label>
      </div>
      {updateSettings.isError && (
        <p className="mt-2 text-sm text-red-700" role="alert">
          {updateSettings.error instanceof ApiError ? updateSettings.error.message : "Couldn't save."}
        </p>
      )}
      <Button
        className="mt-3"
        disabled={!idleOk || !warnOk || updateSettings.isPending}
        onClick={() =>
          updateSettings.mutate(
            { idleLogoutMinutes: Number(idleValue), businessDayWarnHours: Number(warnValue) },
            {
              onSuccess: () => {
                setIdle(null);
                setWarn(null);
              },
            }
          )
        }
      >
        {updateSettings.isPending ? "Saving..." : "Save"}
      </Button>
    </div>
  );
}

export function SettingsPage() {
  usePageHeader(<h1 className="text-base font-semibold text-neutral-800">Settings</h1>);
  return (
    <PageContainer>
      <RestaurantInfoSection />
      <TerminalSection />
      <BackupsSection />
    </PageContainer>
  );
}
