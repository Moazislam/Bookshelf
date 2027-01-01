import type { BookDownload, CodePairing, SyncPeer, SyncStatus } from "@/services/sync";
import { formatDate, relativeTime } from "@/utils";

export function isPhonePlatform(platform: string) {
  return /android|ios|iphone|phone/i.test(platform);
}

export function formatLastSynced(ms: number | null): string {
  if (!ms) return "Not synced yet";
  const diff = Date.now() - ms;
  if (diff >= 0 && diff < 60_000) return "Synced just now";
  if (Math.abs(diff) < 30 * 86_400_000) {
    const rel = relativeTime(ms);
    return `Synced ${rel.charAt(0).toLowerCase()}${rel.slice(1)}`;
  }
  return `Synced ${formatDate(ms)}`;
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

export function isDownloading(download: BookDownload | undefined): boolean {
  return download?.state === "connecting" || download?.state === "downloading" || download?.state === "checking";
}

export function downloadPercent(download: BookDownload | undefined): number | null {
  if (!download || !isDownloading(download) || download.state === "connecting") return null;
  if (download.state === "checking") return 100;
  if (download.total > 0) return Math.min(100, Math.round((download.received / download.total) * 100));
  return null;
}

export type SyncIndicatorKind = "needsYou" | "syncing" | "problem" | "notConnected" | "synced";

/** Android asks for both before the scanner can explain itself. */
export const PHONE_ACCESS =
  "Android may ask for nearby devices and the camera. They are used only to reach your computer and read its code.";

export function peerNeedsAttention(peer: SyncPeer): boolean {
  return peer.state === "firstMerge" || peer.state === "removals" || peer.state === "unpaired";
}

export function syncIndicatorState(status: SyncStatus | null): SyncIndicatorKind | null {
  if (!status?.enabled) return null;
  if (status.restorePending) return "needsYou";
  if (status.peers.length === 0) return null;
  if (status.peers.some(peerNeedsAttention)) return "needsYou";
  if (status.peers.some((p) => p.state === "syncing")) return "syncing";
  if (status.peers.some((p) => p.state === "error")) return "problem";
  if (!status.peers.some((p) => p.state === "idle" && p.lastSyncAt !== null)) return "notConnected";
  return "synced";
}

export function summarizeTitles(items: readonly string[], total: number, limit = 5) {
  const shown = items.slice(0, limit);
  const more = Math.max(0, total - shown.length);
  return { shown, more };
}
