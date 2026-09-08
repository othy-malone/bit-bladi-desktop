import { useEffect, useRef, useState } from "react";
import { Button } from "@bit-bladi/ui";
import { PageContainer } from "../../components/PageContainer";
import { usePageHeader } from "../../lib/PageHeaderContext";
import { ApiError } from "../../lib/apiClient";
import {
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

function BackupsSection() {
  const backups = useBackupsQuery();
  const createBackup = useCreateBackupMutation();

  return (
    <div className="mt-6 rounded-lg border border-soft-sage bg-white shadow-sm p-4">
      <h2 className="mb-1 text-sm font-semibold uppercase tracking-wide text-neutral-500">Backups</h2>
      <p className="mb-3 text-xs text-neutral-500">
        A copy is made automatically every time the business day is closed. You can also make one right now —
        for example, right before you'd otherwise worry about losing data.
      </p>

      {createBackup.isError && (
        <p className="mb-3 rounded-md bg-red-50 p-3 text-sm text-red-700" role="alert">
          {createBackup.error instanceof ApiError ? createBackup.error.message : "Couldn't create a backup."}
        </p>
      )}

      <Button onClick={() => createBackup.mutate()} disabled={createBackup.isPending} variant="secondary">
        {createBackup.isPending ? "Backing up..." : "Backup Now"}
      </Button>

      <div className="mt-4">
        {backups.isLoading && <p className="text-sm text-neutral-500">Loading backups...</p>}
        {backups.data && backups.data.length === 0 && (
          <p className="text-sm text-neutral-500">No backups yet.</p>
        )}
        {backups.data && backups.data.length > 0 && (
          <ul className="divide-y divide-soft-sage/60 text-sm">
            {backups.data.map((backup) => (
              <li key={backup.fileName} className="flex items-center justify-between py-2">
                <span className="text-neutral-700">{new Date(backup.createdAt).toLocaleString()}</span>
                <span className="text-neutral-400">{formatBytes(backup.sizeBytes)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <p className="mt-4 text-xs text-neutral-400">
        Backup files are saved on this computer, next to the app's own database — copying them to a USB
        drive or cloud folder now and then protects against this computer's own hard drive failing. To
        restore one, close the app, replace the current database file with a backup, then reopen it — ask
        for help with this if you ever actually need to do it.
      </p>
    </div>
  );
}

export function SettingsPage() {
  usePageHeader(<h1 className="text-base font-semibold text-neutral-800">Settings</h1>);
  return (
    <PageContainer>
      <RestaurantInfoSection />
      <BackupsSection />
    </PageContainer>
  );
}
