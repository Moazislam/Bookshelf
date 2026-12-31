import { useEffect, useState } from "react";
import { CircleExclamationPoint, Ellipsis, Laptop, Plus, RefreshCw, Smartphone, Trash } from "lucide-react";
import { toast } from "sonner";
import { ask } from "@/components/ui/ConfirmDialog";
import { Badge, Button, Input, Spinner, Switch } from "@/components/ui";
import { Picker } from "@/components/ui/Picker";
import { AddDeviceDialog } from "@/features/sync/AddDeviceDialog";
import { RestoreChoiceCard } from "@/features/sync/RestoreChoiceCard";
import { SyncIndicatorBadge } from "@/features/sync/SyncStatusIndicator";
import { formatLastSynced, isPhonePlatform, syncIndicatorState } from "@/features/sync/helpers";
import { isAndroidApp } from "@/services/androidSystem";
import { errorMessage, isTauri } from "@/services/api";
import { sync, type SyncPeer } from "@/services/sync";
import { initSync, setDevicesScreenOpen, useSync } from "@/stores/sync";
import { Group, Row, SettingResult } from "./layout";
import { SETTINGS_SEARCH as S } from "./search";

function peerStatusLine(peer: SyncPeer): string {
  switch (peer.state) {
    case "syncing":
      return "Syncing…";
    case "offline":
      return peer.message || "Not reachable. Open BookShelf on it and check that both use the same Wi-Fi.";
    case "firstMerge":
      return "Ready to combine libraries.";
    case "removals":
      return `${peer.name} removed ${peer.removals} ${peer.removals === 1 ? "book" : "books"}.`;
    case "unpaired":
      return "The other device removed this one.";
    case "error":
      return peer.message || "Sync could not finish.";
    case "idle":
    default:
      return formatLastSynced(peer.lastSyncAt);
  }
}

function DeviceRow({ peer, restorePending, onAddAgain }: { peer: SyncPeer; restorePending: boolean; onAddAgain: () => void }) {
  const syncNow = useSync((s) => s.syncNow);
  const unpair = useSync((s) => s.unpair);
  const openPreview = useSync((s) => s.openPreview);
  const [busy, setBusy] = useState(false);

  const Icon = isPhonePlatform(peer.platform) ? Smartphone : Laptop;
  const statusText = peerStatusLine(peer);
  const needsAttention = peer.state === "firstMerge" || peer.state === "removals" || peer.state === "unpaired";

  const handleAction = async (action: "sync" | "remove") => {
    if (action === "sync") {
      setBusy(true);
      try {
        await syncNow(peer.deviceId);
      } catch {
        /* toast handled in syncNow */
      } finally {
        setBusy(false);
      }
      return;
    }

    const ok = await ask("Your books, progress, highlights and notes stay on both devices. They will stop syncing with each other.", {
      title: `Remove ${peer.name}?`,
      okLabel: "Remove device",
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      await unpair(peer.deviceId);
    } catch (e) {
      toast.error("Could not remove device", { description: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className="flex flex-col gap-3 py-3.5 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 items-start gap-3">
        <div className="mt-0.5 grid size-9 shrink-0 place-items-center rounded-lg bg-bg-subtle text-muted">
          <Icon aria-hidden="true" className="size-4" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate text-[14px] font-medium">
              <bdi dir="auto">{peer.name}</bdi>
            </span>
            {peer.state === "syncing" && <Spinner className="size-3.5 text-accent" />}
            {needsAttention && (
              <Badge tone="warning">
                <CircleExclamationPoint aria-hidden="true" className="size-3" /> Needs you
              </Badge>
            )}
          </div>
          <p role="status" aria-live="polite" className="mt-0.5 break-words text-[13px] text-muted">
            {statusText}
          </p>
        </div>
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-2 sm:justify-end">
        {peer.state === "firstMerge" && !restorePending && (
          <Button size="sm" variant="primary" onClick={() => void openPreview(peer.deviceId, "firstMerge")}>
            Review first sync
          </Button>
        )}
        {peer.state === "removals" && !restorePending && (
          <Button size="sm" variant="secondary" onClick={() => void openPreview(peer.deviceId, "removals")}>
            Review removals
          </Button>
        )}
        {peer.state === "unpaired" && !restorePending && (
          <Button size="sm" variant="secondary" onClick={onAddAgain}>
            Add again
          </Button>
        )}
        <Picker
          title={peer.name}
          disabled={busy}
          trigger={
            <Button variant="ghost" size="icon-sm" aria-label={`Actions for ${peer.name}`}>
              <Ellipsis />
            </Button>
          }
          options={[
            ...(!restorePending && peer.state !== "unpaired" && peer.state !== "syncing"
              ? [{ id: "sync" as const, label: "Sync now", icon: RefreshCw }]
              : []),
            { id: "remove" as const, label: "Remove device…", icon: Trash, danger: true },
          ]}
          onChange={(action) => void handleAction(action)}
        />
      </div>
    </li>
  );
}

export function DevicesSection() {
  const status = useSync((s) => s.status);
  const setEnabled = useSync((s) => s.setEnabled);
  const setDeviceName = useSync((s) => s.setDeviceName);
  const syncNow = useSync((s) => s.syncNow);

  const [deviceName, setLocalDeviceName] = useState(status?.deviceName ?? "");
  const [toggling, setToggling] = useState(false);
  const [savingName, setSavingName] = useState(false);
  const [syncingAll, setSyncingAll] = useState(false);
  const [permissionMessage, setPermissionMessage] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);

  useEffect(() => {
    setDevicesScreenOpen(true);
    return () => setDevicesScreenOpen(false);
  }, []);

  useEffect(() => {
    if (isTauri() && status === null) void initSync();
  }, [status]);

  useEffect(() => {
    if (status?.deviceName !== undefined) setLocalDeviceName(status.deviceName);
  }, [status?.deviceName]);

  const toggleSync = async (next: boolean) => {
    setPermissionMessage(null);
    setToggling(true);
    try {
      if (next && isAndroidApp()) {
        const perm = await sync.requestPermission();
        if (perm === "denied") {
          setPermissionMessage(
            "Local network permission was not allowed. Turn the switch on again to allow BookShelf to find your other devices.",
          );
          return;
        }
        if (perm === "blocked") {
          setPermissionMessage("Local network permission is blocked. Allow it in Android settings, under BookShelf > Permissions.");
          return;
        }
      }
      await setEnabled(next);
    } catch (e) {
      toast.error(next ? "Could not turn on sync" : "Could not turn off sync", { description: errorMessage(e) });
    } finally {
      setToggling(false);
    }
  };

  const commitDeviceName = async () => {
    if (!status) return;
    const trimmed = deviceName.trim();
    if (!trimmed) {
      setLocalDeviceName(status.deviceName);
      return;
    }
    if (trimmed === status.deviceName) return;
    setSavingName(true);
    try {
      await setDeviceName(trimmed);
    } catch (e) {
      setLocalDeviceName(status.deviceName);
      toast.error("Could not rename this device", { description: errorMessage(e) });
    } finally {
      setSavingName(false);
    }
  };

  const handleSyncNow = async () => {
    setSyncingAll(true);
    try {
      await syncNow();
    } catch {
      /* toast handled in syncNow */
    } finally {
      setSyncingAll(false);
    }
  };

  const enabled = Boolean(status?.enabled);
  const indicator = syncIndicatorState(status);
  const hasSyncablePeers = Boolean(status?.peers.some((p) => p.state !== "unpaired"));
  const anyPeerSyncing = Boolean(status?.peers.some((p) => p.state === "syncing"));

  return (
    <>
      {status?.restorePending && <RestoreChoiceCard />}

      <Group title="Devices">
        {isTauri() && status === null ? (
          <SettingResult setting={S.syncEnabled} className="flex items-center gap-3 py-5 text-[13px] text-muted">
            <Spinner className="size-4" /> Checking device sync…
          </SettingResult>
        ) : (
          <>
            <Row setting={S.syncEnabled}>
              <div className="flex items-center gap-3">
                {enabled && indicator && <SyncIndicatorBadge state={indicator} />}
                <Switch
                  checked={enabled}
                  disabled={toggling || !status}
                  onChange={(on) => void toggleSync(on)}
                  label="Sync with my other devices"
                />
              </div>
            </Row>

            {permissionMessage && (
              <div role="status" aria-live="polite" className="border-b border-border py-3 text-[13px] text-muted">
                {permissionMessage}
              </div>
            )}

            {enabled && status && (
              <>
                <Row setting={S.syncDeviceName}>
                  <Input
                    dir="auto"
                    aria-label="This device's name"
                    value={deviceName}
                    disabled={savingName}
                    onChange={(e) => setLocalDeviceName(e.target.value)}
                    onBlur={() => void commitDeviceName()}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        void commitDeviceName();
                        e.currentTarget.blur();
                      }
                    }}
                    className="w-56 max-w-full"
                  />
                </Row>

                <SettingResult setting={S.syncDevices} description={status.peers.map((p) => p.name).join(" ")} className="py-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="text-[14px] font-medium">{S.syncDevices.label}</div>
                      <p className="mt-0.5 text-[13px] text-muted">Both apps must be open and on the same Wi-Fi.</p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        size="sm"
                        disabled={status.restorePending || syncingAll || anyPeerSyncing || !hasSyncablePeers}
                        onClick={() => void handleSyncNow()}
                      >
                        {syncingAll || anyPeerSyncing ? <Spinner className="size-3.5" /> : <RefreshCw />} Sync now
                      </Button>
                      <Button size="sm" variant="primary" disabled={status.restorePending} onClick={() => setAddOpen(true)}>
                        <Plus /> Add a device
                      </Button>
                    </div>
                  </div>

                  {status.peers.length === 0 ? (
                    <p className="mt-4 rounded-xl border border-dashed border-border-strong px-4 py-5 text-center text-[13px] text-muted">
                      No paired devices yet. Choose Add a device to connect a phone or computer on the same Wi-Fi.
                    </p>
                  ) : (
                    <ul className="mt-3 divide-y divide-border">
                      {status.peers.map((peer) => (
                        <DeviceRow
                          key={peer.deviceId}
                          peer={peer}
                          restorePending={status.restorePending}
                          onAddAgain={() => setAddOpen(true)}
                        />
                      ))}
                    </ul>
                  )}
                </SettingResult>
              </>
            )}
          </>
        )}
      </Group>

      <AddDeviceDialog open={addOpen} onOpenChange={setAddOpen} />
    </>
  );
}
