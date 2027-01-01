/**
 * Typed wrappers for syncing with paired devices on the same network.
 */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export type SyncPeerState = "idle" | "syncing" | "offline" | "firstMerge" | "removals" | "unpaired" | "error";

export interface SyncPeer {
  deviceId: string;
  name: string;
  platform: string;
  /** Milliseconds since 1970. */
  lastSyncAt: number | null;
  state: SyncPeerState;
  message: string | null;
  /** Books this sync would remove, while `state` is "removals". */
  removals: number;
}

export interface SyncStatus {
  enabled: boolean;
  /** Desktop only: other devices can connect to this one. Phones always start the connection. */
  supportsListening: boolean;
  deviceName: string;
  port: number | null;
  addresses: string[];
  pairingOpen: boolean;
  /** The library was restored from a backup. Nothing syncs until the user chooses. */
  restorePending: boolean;
  peers: SyncPeer[];
}

/** Lists hold at most 50 titles or names; the counts are complete. */
export interface SyncPreview {
  booksAdded: string[];
  addedCount: number;
  booksMatched: number;
  booksRemoved: string[];
  removedCount: number;
  tagsMerged: string[];
  tagsMergedCount: number;
}

export interface FoundDevice {
  name: string;
  /** host:port */
  address: string;
}

/** Dark squares as an SVG path on a `size` by `size` grid. */
export interface QrPicture {
  size: number;
  path: string;
}

export interface PairingWindow {
  /** Null while this computer has no network address a phone could reach. */
  qr: QrPicture | null;
  expiresInMs: number;
}

export type CodeProblem =
  "invalid" | "version" | "permission" | "expired" | "busy" | "offline" | "differentNetwork" | "unreachable" | "other";

export interface CodePairing {
  peer: SyncPeer | null;
  problem: CodeProblem | null;
  /** The name in the code, or "" when it was not read. */
  computer: string;
}

export interface PairingPrompt {
  code: string;
  deviceName: string;
  platform: string;
}

export interface BookDownload {
  documentId: string;
  state: "connecting" | "downloading" | "checking" | "done" | "canceled" | "failed";
  received: number;
  total: number;
  message: string | null;
}

export interface PairingResult {
  paired: boolean;
  /** The device that was added. */
  deviceId?: string | null;
  message: string | null;
}

export const sync = {
  status: () => invoke<SyncStatus>("sync_status"),
  setEnabled: (on: boolean) => invoke<SyncStatus>("sync_set_enabled", { on }),
  setDeviceName: (name: string) => invoke<SyncStatus>("sync_set_device_name", { name }),
  setActive: (active: boolean) => invoke<void>("sync_set_active", { active }),
  openPairing: () => invoke<PairingWindow>("sync_open_pairing"),
  cancelPairing: () => invoke<void>("sync_cancel_pairing"),
  findDevices: () => invoke<FoundDevice[]>("sync_find_devices"),
  pairWith: (address: string) => invoke<SyncPeer>("sync_pair_with", { address }),
  /** Pairs using the text of a scanned QR code. Ordinary problems come back in the result. */
  pairWithCode: (code: string) => invoke<CodePairing>("sync_pair_with_code", { code }),
  /** True only when Windows has a rule that blocks this copy of BookShelf. */
  firewallBlocked: () => invoke<boolean>("sync_firewall_blocked"),
  /** Shows one Windows confirmation. Rejects with a plain sentence. */
  allowFirewall: () => invoke<void>("sync_allow_firewall"),
  answerPairing: (accept: boolean) => invoke<void>("sync_answer_pairing", { accept }),
  now: (deviceId?: string) => invoke<SyncStatus>("sync_now", { deviceId: deviceId ?? null }),
  preview: (deviceId: string) => invoke<SyncPreview>("sync_preview", { deviceId }),
  approve: (deviceId: string) => invoke<SyncStatus>("sync_approve", { deviceId }),
  keepBooks: (deviceId: string) => invoke<SyncStatus>("sync_keep_books", { deviceId }),
  unpair: (deviceId: string) => invoke<SyncStatus>("sync_unpair", { deviceId }),
  resolveRestore: (choice: "merge" | "replace") => invoke<SyncStatus>("sync_resolve_restore", { choice }),
  /** Always "granted" outside Android 17 and later. "blocked" means Android will not ask again. */
  requestPermission: () => invoke<"granted" | "denied" | "blocked">("sync_request_permission"),
  /** Name of the device the saved reading position came from; null when it was read here. */
  positionDevice: (documentId: string) => invoke<string | null>("sync_position_device", { documentId }),
  /** Resolves when the book is on this device. Rejects with a plain sentence. */
  downloadBook: (documentId: string) => invoke<void>("sync_download_book", { documentId }),
  cancelDownload: (documentId: string) => invoke<void>("sync_cancel_download", { documentId }),

  onStatus: (handler: (status: SyncStatus) => void) => listen<SyncStatus>("sync-status", ({ payload }) => handler(payload)),
  onPairing: (handler: (prompt: PairingPrompt) => void) => listen<PairingPrompt>("sync-pairing", ({ payload }) => handler(payload)),
  onPairingEnded: (handler: (result: PairingResult) => void) =>
    listen<PairingResult>("sync-pairing-ended", ({ payload }) => handler(payload)),
  /** Local ids of the changed books. An empty list means anything may have changed. */
  onApplied: (handler: (documents: string[]) => void) =>
    listen<{ documents: string[] }>("sync-applied", ({ payload }) => handler(payload.documents)),
  onDownload: (handler: (download: BookDownload) => void) => listen<BookDownload>("sync-download", ({ payload }) => handler(payload)),
};
