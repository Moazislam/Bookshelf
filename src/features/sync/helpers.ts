import type { BookDownload, CodePairing, SyncPeer, SyncStatus } from "@/services/sync";
import { formatDate } from "@/utils";

/** Routine background checks stay quiet until they take noticeable time. */
export const NOTICEABLE_SYNC_MS = 2_500;

export function isPhonePlatform(platform: string) {
  return /android|ios|iphone|phone/i.test(platform);
}

export function formatShortAge(ms: number, now = Date.now()): string {
  const diff = Math.max(0, now - ms);
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} d ago`;
  return formatDate(ms);
}

export function formatLastSynced(ms: number | null, now = Date.now()): string {
  if (!ms) return "Not synced yet";
  const age = formatShortAge(ms, now);
  return age === "just now" ? "Synced just now" : `Synced ${age}`;
}

export function formatPendingChanges(count: number, peerName: string): string {
  return `${count} ${count === 1 ? "change" : "changes"} will sync when ${peerName} is open`;
}

export function formatDeviceAddress(addresses: readonly string[], port: number | null): string | null {
  const first = addresses[0];
  if (!first || port === null) return null;
  return first.includes(":") ? `[${first}]:${port}` : `${first}:${port}`;
}

export function formatPairingCode(code: string) {
  const digits = code.replace(/\s+/g, "");
  const grouped = digits.length === 6 ? `${digits.slice(0, 3)} ${digits.slice(3)}` : code.trim();
  const spoken = digits.split("").join(", ");
  return { grouped, spoken };
}

/** What to say after a scanned code did not connect. Network causes are guesses, so word them as such. */
export function codeProblemText({ problem, computer }: Pick<CodePairing, "problem" | "computer">): string {
  const name = computer || "your computer";
  switch (problem) {
    case "invalid":
      return "That code could not be read as a BookShelf code. Scan the one shown on your computer.";
    case "version":
      return "Your computer uses a different version of BookShelf. Update BookShelf on both devices, then scan again.";
    case "permission":
      return "BookShelf isn't allowed to reach your computer. Allow Nearby devices in Android settings, under BookShelf > Permissions.";
    case "expired":
      return "That code is no longer active. Scan the one on your computer now.";
    case "busy":
      return "Another device is connecting. Wait a moment, then scan again.";
    case "offline":
      return "This phone isn't on Wi-Fi. Connect it to the same Wi-Fi as your computer, then scan again.";
    case "differentNetwork":
      return `Could not reach ${name}. The two devices look like they are on different networks. Connect both to the same Wi-Fi, then scan again.`;
    case "unreachable":
      return `Could not reach ${name}. Its firewall or your Wi-Fi may be blocking it. Look for a message on the computer, then scan again.`;
    default:
      return `Could not connect to ${name}. Scan the code again.`;
  }
}

/** Nothing is paired yet, and no restore choice is waiting. */
export function canStartSync(status: SyncStatus | null): boolean {
  return status !== null && status.peers.length === 0 && !status.restorePending;
}

export function remoteDeviceLabel(peers: readonly SyncPeer[] | undefined): string {
  const paired = (peers ?? []).filter((p) => p.state !== "unpaired");
  return paired.length === 1 ? `On ${paired[0].name}` : "On another device";
}

export function remoteDeviceKind(peers: readonly SyncPeer[] | undefined): "phone" | "computer" | "other" {
  const paired = (peers ?? []).filter((p) => p.state !== "unpaired");
  if (paired.length !== 1) return "other";
  return isPhonePlatform(paired[0].platform) ? "phone" : "computer";
}

export function remoteUnreachableReason(status: SyncStatus | null): string | null {
  if (!status?.enabled) return "Turn on device sync in Settings > Devices to download a copy of this book.";
  const paired = status.peers.filter((p) => p.state !== "unpaired");
  if (paired.length === 0) return "Pair a device in Settings > Devices to download this book.";
  if (paired.every((p) => p.state === "firstMerge")) {
    return `Finish combining libraries with ${paired[0].name} before downloading books.`;
  }
  if (paired.every((p) => p.state === "offline" || p.state === "error")) {
    if (paired.length === 1) {
      return paired[0].state === "error" && paired[0].message
        ? paired[0].message
        : `Open BookShelf on ${paired[0].name} on the same Wi-Fi to get this book.`;
    }
    return "Open BookShelf on your other device on the same Wi-Fi to get this book.";
  }
  return null;
}

export function isDownloading(download: BookDownload | undefined): boolean {
  return (
    download?.state === "queued" || download?.state === "connecting" || download?.state === "downloading" || download?.state === "checking"
  );
}

export function downloadPercent(download: BookDownload | undefined): number | null {
  if (!download || !isDownloading(download) || download.state === "connecting" || download.state === "queued") return null;
  if (download.state === "checking") return 100;
  if (download.total > 0) return Math.min(100, Math.round((download.received / download.total) * 100));
  return null;
}

export function isVisibleSyncing(peer: SyncPeer, now = Date.now()): boolean {
  if (peer.state !== "syncing") return false;
  if (peer.manualSync || peer.awaitingRemoteCombine) return true;
  if (peer.syncStartedAt == null) return true;
  return now - peer.syncStartedAt >= NOTICEABLE_SYNC_MS;
}

export type SyncIndicatorKind = "needsYou" | "syncing" | "problem" | "pending" | "synced" | "waiting";

/** Android asks for both before the scanner can explain itself. */
export const PHONE_ACCESS =
  "Android may ask for nearby devices and the camera. They are used only to reach your computer and read its code.";

export function peerNeedsAttention(peer: SyncPeer): boolean {
  return peer.state === "firstMerge" || peer.state === "removals" || peer.state === "unpaired";
}

export function syncIndicatorState(status: SyncStatus | null, now = Date.now()): SyncIndicatorKind | null {
  if (!status?.enabled) return null;
  if (status.restorePending) return "needsYou";
  if (status.peers.length === 0) return null;
  if (status.peers.some(peerNeedsAttention)) return "needsYou";
  if (status.peers.some((p) => isVisibleSyncing(p, now))) return "syncing";
  if (status.peers.some((p) => p.state === "error")) return "problem";
  if (status.peers.some((p) => (p.pendingChanges ?? 0) > 0)) return "pending";
  if (status.peers.some((p) => p.lastSyncAt !== null)) return "synced";
  return "waiting";
}

export interface SyncStatusSummary {
  kind: SyncIndicatorKind;
  label: string;
  compactLabel: string;
  detail: string;
  ariaLabel: string;
  /** True only when the user actually has an active/connected sync state vs calm neutral offline/synced. */
  recent: boolean;
  /** Announce to screen readers only for actionable states or user-requested sync. */
  announce: boolean;
}

export function syncStatusSummary(status: SyncStatus | null, now = Date.now()): SyncStatusSummary | null {
  const kind = syncIndicatorState(status, now);
  if (!kind || !status) return null;

  switch (kind) {
    case "needsYou": {
      const removals = status.peers.find((p) => p.state === "removals");
      const label = removals ? `Review ${removals.removals} removed` : "Sync needs you";
      return {
        kind,
        label,
        compactLabel: "Needs you",
        detail: label,
        ariaLabel: `Device sync: ${label}`,
        recent: false,
        announce: true,
      };
    }
    case "syncing": {
      const waitingCombine = status.peers.find((p) => p.awaitingRemoteCombine);
      const label = waitingCombine ? `Finishing with ${waitingCombine.name}…` : "Syncing…";
      return {
        kind,
        label,
        compactLabel: "Syncing…",
        detail: label,
        ariaLabel: `Device sync: ${label}`,
        recent: true,
        announce: true,
      };
    }
    case "problem": {
      const errored = status.peers.find((p) => p.state === "error");
      const detail = errored?.message || "Sync could not finish. Open Settings > Devices to fix it.";
      return {
        kind,
        label: "Sync problem",
        compactLabel: "Sync problem",
        detail,
        ariaLabel: `Device sync problem: ${detail}`,
        recent: false,
        announce: true,
      };
    }
    case "pending": {
      const pendingPeer = status.peers.find((p) => (p.pendingChanges ?? 0) > 0)!;
      const total = status.peers.reduce((sum, p) => Math.max(sum, p.pendingChanges ?? 0), 0);
      const detail =
        status.peers.length === 1
          ? formatPendingChanges(total, pendingPeer.name)
          : `${total} ${total === 1 ? "change" : "changes"} will sync when your other device is open`;
      const compactLabel = `${total} ${total === 1 ? "change" : "changes"} waiting`;
      return {
        kind,
        label: compactLabel,
        compactLabel,
        detail,
        ariaLabel: `Device sync: ${detail}`,
        recent: false,
        announce: false,
      };
    }
    case "synced": {
      const latest = status.peers.reduce<number | null>(
        (best, p) => (p.lastSyncAt && (!best || p.lastSyncAt > best) ? p.lastSyncAt : best),
        null,
      );
      const label = formatLastSynced(latest, now);
      const anyIdle = status.peers.some((p) => p.state === "idle" && p.lastSyncAt !== null);
      return {
        kind,
        label,
        compactLabel: label,
        detail: label,
        ariaLabel: `Device sync: ${label}`,
        recent: anyIdle,
        announce: false,
      };
    }
    case "waiting": {
      const name = status.peers.length === 1 ? status.peers[0].name : "other device";
      const label = `Waiting for ${name}`;
      return {
        kind,
        label,
        compactLabel: "Waiting",
        detail: label,
        ariaLabel: `Device sync: ${label}`,
        recent: false,
        announce: false,
      };
    }
  }
}

export function summarizeTitles(items: readonly string[], total: number, limit = 5) {
  const shown = items.slice(0, limit);
  const more = Math.max(0, total - shown.length);
  return { shown, more };
}
