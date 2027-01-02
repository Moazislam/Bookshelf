import { toast } from "sonner";
import { create } from "zustand";
import { flushOpenNotes } from "@/components/notes/noteFlush";
import { flushReadingPosition } from "@/features/reading/position";
import { isAndroidApp } from "@/services/androidSystem";
import { errorMessage, isTauri } from "@/services/api";
import { enqueuePdfProcessing } from "@/services/pdfProcessing";
import {
  sync,
  type BookDownload,
  type MergeCompletedEvent,
  type PairingPrompt,
  type PairingResult,
  type SyncPeer,
  type SyncPreview,
  type SyncStatus,
} from "@/services/sync";
import { refreshLibrary, useLibrary } from "@/stores/library";
import { useSettings } from "@/stores/settings";

export interface ActivePreview {
  deviceId: string;
  kind: "firstMerge" | "removals";
  data: SyncPreview | null;
  loading: boolean;
  error: string | null;
}

export interface PairingEndedNotice extends PairingResult {
  id: number;
}

export interface AppliedSyncBatch {
  revision: number;
  /** Changed document IDs, or empty when anything may have changed. */
  documents: string[];
}

interface SyncStoreState {
  status: SyncStatus | null;
  pairingPrompt: PairingPrompt | null;
  pairingEnded: PairingEndedNotice | null;
  pairingDialogOpen: boolean;
  /** The Add a device window, opened from the sidebar, Home or Settings. */
  addingDevice: boolean;
  preview: ActivePreview | null;
  /** Shown on a PC when the paired phone completes the first combine. */
  mergeCompleted: MergeCompletedEvent | null;
  downloads: Record<string, BookDownload>;
  downloadQueue: string[];
  revision: number;
  lastApplied: AppliedSyncBatch;

  setPairingDialogOpen: (open: boolean) => void;
  /** Turns sync on if needed, then opens Add a device. */
  startAddingDevice: () => Promise<void>;
  stopAddingDevice: () => Promise<void>;
  clearPairingPrompt: () => void;
  dismissMergeCompleted: () => void;
  setEnabled: (on: boolean) => Promise<SyncStatus>;
  setDeviceName: (name: string) => Promise<SyncStatus>;
  resolveRestore: (choice: "merge" | "replace") => Promise<SyncStatus>;
  syncNow: (deviceId?: string) => Promise<SyncStatus | null>;
  openPreview: (deviceId: string, kind: "firstMerge" | "removals") => Promise<void>;
  closePreview: () => void;
  approve: (deviceId: string) => Promise<SyncStatus | null>;
  keepBooks: (deviceId: string) => Promise<SyncStatus | null>;
  undoMerge: (backupId: string) => Promise<SyncStatus | null>;
  sendBook: (documentId: string, deviceId: string) => Promise<SyncStatus | null>;
  unpair: (deviceId: string) => Promise<SyncStatus | null>;
  downloadBook: (documentId: string) => Promise<boolean>;
  downloadBooks: (documentIds: string[]) => void;
  retryFailedDownloads: () => void;
  cancelDownload: (documentId: string) => Promise<void>;
  cancelAllDownloads: () => Promise<void>;
  clearDownload: (documentId: string) => void;
  dismissDownloadQueue: () => void;
}

const APPLIED_COALESCE_MS = 150;
const FIRST_SYNC_WAIT_S = 20;
const RESTORE_TOAST_ID = "sync-restore";
const firstMergeToastId = (deviceId: string) => `sync-first-merge-${deviceId}`;
const removalsToastId = (deviceId: string) => `sync-removals-${deviceId}`;

let initPromise: Promise<void> | null = null;
let unlisteners: Array<() => void> = [];
let visibilityListener: (() => void) | null = null;
let appliedTimer: ReturnType<typeof setTimeout> | undefined;
/** `null` means an empty list arrived (anything may have changed). */
let pendingAppliedDocs: Set<string> | null | undefined;
let pairingEndedSeq = 0;
let previewRequestSeq = 0;
let startupNoticesChecked = false;
let notifiedRestore = false;
let devicesScreenOpen = false;
let turnedOnToAdd = false;
interface DownloadCompletion {
  seq: number;
  promise: Promise<void>;
  sawResolve: boolean;
  sawDoneEvent: boolean;
}

const notifiedFirstMerge = new Set<string>();
const notifiedRemovals = new Map<string, number>();
const canceledDownloads = new Set<string>();
const downloadAttempt = new Map<string, number>();
const activeDownloads = new Map<string, number>();
const downloadCompletions = new Map<string, DownloadCompletion>();

function queueDownloadedPdf(documentId: string) {
  const doc = useLibrary.getState().byId[documentId];
  if (!doc || doc.format !== "pdf" || doc.remoteOnly || doc.missing) return;
  const extract = useSettings.getState().values["library.extractText"];
  if (!doc.metadataReady || (extract && !doc.textIndexed)) {
    enqueuePdfProcessing([doc.id]);
  }
}

async function completeDownload(documentId: string, expectedAttempt: number) {
  await refreshLibrary();
  if ((downloadAttempt.get(documentId) ?? 0) === expectedAttempt) {
    useSync.getState().clearDownload(documentId);
  }
  queueDownloadedPdf(documentId);
}

/** Turns sync on, asking Android first. Returns what to tell the user when Android said no. */
export async function turnOnSync(): Promise<string | null> {
  if (isAndroidApp()) {
    const permission = await sync.requestPermission();
    if (permission === "denied") return "BookShelf uses nearby devices only to reach your computer over Wi-Fi. Try again and choose Allow.";
    if (permission === "blocked") {
      return "Nearby devices is blocked. Allow it in Android settings, under BookShelf > Permissions.";
    }
  }
  await useSync.getState().setEnabled(true);
  return null;
}

export function openDevicesSettings() {
  window.dispatchEvent(new CustomEvent("bookshelf:navigate-settings", { detail: "devices" }));
}

export function setDevicesScreenOpen(open: boolean) {
  devicesScreenOpen = open;
  if (open && notifiedRestore) {
    toast.dismiss(RESTORE_TOAST_ID);
  }
}

function initialState() {
  return {
    status: null,
    pairingPrompt: null,
    pairingEnded: null,
    pairingDialogOpen: false,
    addingDevice: false,
    preview: null,
    mergeCompleted: null as MergeCompletedEvent | null,
    downloads: {} as Record<string, BookDownload>,
    downloadQueue: [] as string[],
    revision: 0,
    lastApplied: { revision: 0, documents: [] as string[] },
  };
}

function notifyForStatus(status: SyncStatus, isStartup: boolean) {
  if (!status.restorePending && notifiedRestore) {
    notifiedRestore = false;
    toast.dismiss(RESTORE_TOAST_ID);
  }

  const activeRemovals = new Set(status.enabled ? status.peers.filter((p) => p.state === "removals").map((p) => p.deviceId) : []);
  for (const deviceId of [...notifiedRemovals.keys()]) {
    if (!activeRemovals.has(deviceId)) {
      notifiedRemovals.delete(deviceId);
      toast.dismiss(removalsToastId(deviceId));
    }
  }

  const activeFirstMerge = new Set(status.enabled ? status.peers.filter((p) => p.state === "firstMerge").map((p) => p.deviceId) : []);
  for (const deviceId of [...notifiedFirstMerge]) {
    if (!activeFirstMerge.has(deviceId)) {
      notifiedFirstMerge.delete(deviceId);
      toast.dismiss(firstMergeToastId(deviceId));
    }
  }

  if (devicesScreenOpen) return;

  if (status.restorePending) {
    if (!notifiedRestore) {
      notifiedRestore = true;
      toast("This library was restored from a backup", {
        id: RESTORE_TOAST_ID,
        description: "Choose how your other devices should treat it before syncing resumes.",
        duration: 10000,
        action: { label: "Choose", onClick: openDevicesSettings },
      });
    }
    return;
  }

  if (!status.enabled) return;

  const openPreview = useSync.getState().preview;
  for (const peer of status.peers) {
    if (peer.state === "removals") {
      if (openPreview?.kind === "removals" && openPreview.deviceId === peer.deviceId) continue;
      if (notifiedRemovals.get(peer.deviceId) !== peer.removals) {
        notifiedRemovals.set(peer.deviceId, peer.removals);
        const count = peer.removals;
        toast(`${peer.name} removed ${count} ${count === 1 ? "book" : "books"}`, {
          id: removalsToastId(peer.deviceId),
          description: "Choose whether to remove them here too.",
          duration: 10000,
          action: {
            label: "Review",
            onClick: () => void useSync.getState().openPreview(peer.deviceId, "removals"),
          },
        });
      }
    }
  }

  if (isStartup && !startupNoticesChecked) {
    startupNoticesChecked = true;
    const waiting = status.peers.find(
      (p) =>
        p.state === "firstMerge" &&
        !notifiedFirstMerge.has(p.deviceId) &&
        !(openPreview?.kind === "firstMerge" && openPreview.deviceId === p.deviceId),
    );
    if (waiting) {
      notifiedFirstMerge.add(waiting.deviceId);
      toast(`Ready to combine libraries with ${waiting.name}`, {
        id: firstMergeToastId(waiting.deviceId),
        description: "Review what will change before your first sync.",
        duration: 8000,
        action: {
          label: "Review",
          onClick: () => void useSync.getState().openPreview(waiting.deviceId, "firstMerge"),
        },
      });
    }
  }
}

async function flushAppliedBatch() {
  const batch = pendingAppliedDocs;
  pendingAppliedDocs = undefined;
  if (batch === undefined) return;
  const documents = batch === null ? [] : [...batch];

  await Promise.all([
    refreshLibrary().catch((e) => console.warn("Could not refresh library after sync", e)),
    useSettings.getState().reloadQueue(),
  ]);

  useSync.setState((s) => {
    const revision = s.revision + 1;
    return { revision, lastApplied: { revision, documents } };
  });
}

function scheduleAppliedRefresh(documents: string[]) {
  if (pendingAppliedDocs === undefined) {
    pendingAppliedDocs = documents.length === 0 ? null : new Set(documents);
  } else if (documents.length === 0 || pendingAppliedDocs === null) {
    pendingAppliedDocs = null;
  } else {
    for (const id of documents) pendingAppliedDocs.add(id);
  }
  clearTimeout(appliedTimer);
  appliedTimer = setTimeout(() => {
    appliedTimer = undefined;
    void flushAppliedBatch();
  }, APPLIED_COALESCE_MS);
}

export async function handleSyncVisibilityChange() {
  const status = useSync.getState().status;
  if (!status?.enabled) return;

  if (document.visibilityState === "visible") {
    void sync.setActive(true).catch((e) => console.warn("Could not activate sync", e));
    return;
  }

  // Save the open book's reading position and open note before telling sync we are hidden.
  await Promise.all([flushReadingPosition().catch(() => {}), flushOpenNotes().catch(() => {})]);
  if (document.visibilityState === "hidden" && useSync.getState().status?.enabled) {
    void sync.setActive(false).catch((e) => console.warn("Could not pause sync", e));
  }
}

function reportManualSyncOutcome(status: SyncStatus, deviceId?: string) {
  const targets: SyncPeer[] = deviceId ? status.peers.filter((p) => p.deviceId === deviceId) : status.peers;
  if (!targets.length) return;
  const errored = targets.find((p) => p.state === "error" && p.message);
  if (errored?.message) {
    toast.error(`Could not sync with ${errored.name}`, { description: errored.message });
    return;
  }
  if (targets.every((p) => p.state === "offline")) {
    const name = targets.length === 1 ? targets[0].name : "Your other devices";
    toast.warning(`${name} ${targets.length === 1 ? "is" : "are"} not reachable`, {
      description: targets[0].message || "Open BookShelf on it and check that both use the same Wi-Fi.",
    });
  }
}

export const useSync = create<SyncStoreState>((set, get) => ({
  ...initialState(),

  setPairingDialogOpen: (open) =>
    set((s) => ({
      pairingDialogOpen: open,
      pairingPrompt: open ? s.pairingPrompt : null,
      pairingEnded: open ? s.pairingEnded : null,
    })),

  clearPairingPrompt: () => set({ pairingPrompt: null }),
  dismissMergeCompleted: () => set({ mergeCompleted: null }),

  startAddingDevice: async () => {
    const status = get().status;
    if (!status || status.restorePending) return;
    try {
      if (!status.enabled) {
        const refusal = await turnOnSync();
        if (refusal) {
          toast.error("Could not turn on sync", { description: refusal, duration: 10000 });
          return;
        }
        turnedOnToAdd = true;
      }
      set({ addingDevice: true });
    } catch (e) {
      toast.error("Could not turn on sync", { description: errorMessage(e) });
    }
  },

  stopAddingDevice: async () => {
    set({ addingDevice: false });
    if (!turnedOnToAdd) return;
    turnedOnToAdd = false;
    // Looking without adding anything should leave sync as it was.
    try {
      const status = await sync.status();
      if (status.enabled && !status.peers.length && !get().addingDevice) await get().setEnabled(false);
    } catch (e) {
      console.warn("Could not turn sync off again", e);
    }
  },

  setEnabled: async (on) => {
    const status = await sync.setEnabled(on);
    set({ status });
    notifyForStatus(status, false);
    if (status.enabled && typeof document !== "undefined" && document.visibilityState === "visible") {
      void sync.setActive(true).catch(() => {});
    }
    return status;
  },

  setDeviceName: async (name) => {
    const status = await sync.setDeviceName(name);
    set({ status });
    return status;
  },

  resolveRestore: async (choice) => {
    const status = await sync.resolveRestore(choice);
    set({ status });
    notifyForStatus(status, false);
    return status;
  },

  syncNow: async (deviceId) => {
    if (!get().status?.enabled) return null;
    try {
      const status = await sync.now(deviceId);
      set({ status });
      notifyForStatus(status, false);
      reportManualSyncOutcome(status, deviceId);
      return status;
    } catch (e) {
      toast.error("Could not sync", { description: errorMessage(e) });
      throw e;
    }
  },

  openPreview: async (deviceId, kind) => {
    if (!get().status?.enabled) return;
    toast.dismiss(kind === "firstMerge" ? firstMergeToastId(deviceId) : removalsToastId(deviceId));
    const seq = ++previewRequestSeq;
    const retry = Boolean(get().preview?.error);
    set({ preview: { deviceId, kind, data: null, loading: true, error: null } });
    const peer = () => get().status?.peers.find((p) => p.deviceId === deviceId);
    const replaced = () => previewRequestSeq !== seq || get().preview?.deviceId !== deviceId;
    // Right after pairing, the first sync is still on its way.
    if (kind === "firstMerge" && retry && peer()?.state !== kind) void sync.now(deviceId).catch(() => {});
    for (let waited = 0; kind === "firstMerge" && peer()?.state !== kind; waited++) {
      if (waited === FIRST_SYNC_WAIT_S || !peer()) {
        const error = `Could not reach ${peer()?.name ?? "the other device"}. Keep BookShelf open on both devices, then try again.`;
        set({ preview: { deviceId, kind, data: null, loading: false, error } });
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
      if (replaced()) return;
      if (peer()?.state === kind) break;
      const status = await sync.status().catch(() => null);
      if (replaced()) return;
      if (status) set({ status });
    }
    try {
      const data = await sync.preview(deviceId);
      if (replaced()) return;
      set({ preview: { deviceId, kind, data, loading: false, error: null } });
    } catch (e) {
      if (replaced()) return;
      set({ preview: { deviceId, kind, data: null, loading: false, error: errorMessage(e) } });
    }
  },

  closePreview: () => {
    previewRequestSeq++;
    set({ preview: null });
  },

  approve: async (deviceId) => runDecision(deviceId, sync.approve, get, set),

  keepBooks: async (deviceId) => runDecision(deviceId, sync.keepBooks, get, set),

  undoMerge: async (backupId) => {
    const status = await sync.undoMerge(backupId);
    set((s) => ({
      status,
      mergeCompleted: s.mergeCompleted?.backupId === backupId ? null : s.mergeCompleted,
      preview: null,
    }));
    notifyForStatus(status, false);
    await Promise.all([refreshLibrary().catch(() => {}), useSettings.getState().reloadQueue()]);
    return status;
  },

  sendBook: async (documentId, deviceId) => {
    if (!get().status?.enabled) return null;
    const status = await sync.sendBook(documentId, deviceId);
    set({ status });
    notifyForStatus(status, false);
    return status;
  },

  unpair: async (deviceId) => {
    if (!get().status?.enabled) return null;
    const status = await sync.unpair(deviceId);
    set((s) => ({ status, preview: s.preview?.deviceId === deviceId ? null : s.preview }));
    notifyForStatus(status, false);
    return status;
  },

  downloadBook: async (documentId) => {
    if (!get().status?.enabled) return false;
    const seq = (downloadAttempt.get(documentId) ?? 0) + 1;
    downloadAttempt.set(documentId, seq);
    activeDownloads.set(documentId, seq);
    downloadCompletions.delete(documentId);
    canceledDownloads.delete(documentId);
    set((s) => ({
      downloads: {
        ...s.downloads,
        [documentId]: { documentId, state: "connecting", received: 0, total: 0, message: null },
      },
      downloadQueue: s.downloadQueue.includes(documentId) ? s.downloadQueue : [...s.downloadQueue, documentId],
    }));
    try {
      await sync.downloadBook(documentId);
      if (downloadAttempt.get(documentId) !== seq) return false;
      canceledDownloads.delete(documentId);
      let completion = downloadCompletions.get(documentId);
      if (completion?.seq === seq) {
        completion.sawResolve = true;
        if (completion.sawDoneEvent) downloadCompletions.delete(documentId);
      } else {
        const promise = completeDownload(documentId, seq);
        completion = { seq, promise, sawResolve: true, sawDoneEvent: false };
        downloadCompletions.set(documentId, completion);
      }
      await completion.promise;
      return true;
    } catch (e) {
      if (downloadAttempt.get(documentId) !== seq) return false;
      const existing = downloadCompletions.get(documentId);
      if (existing?.seq === seq) downloadCompletions.delete(documentId);
      const current = get().downloads[documentId];
      if (canceledDownloads.has(documentId) || current?.state === "canceled") return false;
      set((s) => ({
        downloads: {
          ...s.downloads,
          [documentId]: {
            documentId,
            state: "failed",
            received: current?.received ?? 0,
            total: current?.total ?? 0,
            message: errorMessage(e),
          },
        },
      }));
      return false;
    } finally {
      if (activeDownloads.get(documentId) === seq) activeDownloads.delete(documentId);
    }
  },

  downloadBooks: (documentIds) => {
    if (!get().status?.enabled) return;
    const unique = [...new Set(documentIds)].filter((id) => {
      const st = get().downloads[id]?.state;
      return st !== "queued" && st !== "connecting" && st !== "downloading" && st !== "checking";
    });
    if (!unique.length) return;
    set((s) => {
      const downloads = { ...s.downloads };
      const downloadQueue = [...s.downloadQueue];
      for (const id of unique) {
        canceledDownloads.delete(id);
        downloads[id] = { documentId: id, state: "queued", received: 0, total: 0, message: null };
        if (!downloadQueue.includes(id)) downloadQueue.push(id);
      }
      return { downloads, downloadQueue };
    });
    void (async () => {
      for (const id of unique) {
        if (canceledDownloads.has(id) || get().downloads[id]?.state !== "queued") continue;
        await get().downloadBook(id);
      }
    })();
  },

  retryFailedDownloads: () => {
    const failed = get().downloadQueue.filter((id) => get().downloads[id]?.state === "failed");
    if (failed.length) get().downloadBooks(failed);
  },

  cancelDownload: async (documentId) => {
    if (!get().status?.enabled) return;
    const wasQueued = get().downloads[documentId]?.state === "queued";
    canceledDownloads.add(documentId);
    set((s) => {
      const current = s.downloads[documentId];
      if (!current) return s;
      return {
        downloads: {
          ...s.downloads,
          [documentId]: { ...current, state: "canceled", message: null },
        },
      };
    });
    if (wasQueued) return;
    try {
      await sync.cancelDownload(documentId);
    } catch {
      /* ignore cancel race */
    }
  },

  cancelAllDownloads: async () => {
    const active = get().downloadQueue.filter((id) => {
      const st = get().downloads[id]?.state;
      return st === "queued" || st === "connecting" || st === "downloading" || st === "checking";
    });
    await Promise.all(active.map((id) => get().cancelDownload(id)));
  },

  clearDownload: (documentId) =>
    set((s) => {
      if (!(documentId in s.downloads) && !s.downloadQueue.includes(documentId)) return s;
      const { [documentId]: _removed, ...rest } = s.downloads;
      return { downloads: rest, downloadQueue: s.downloadQueue.filter((id) => id !== documentId) };
    }),

  dismissDownloadQueue: () =>
    set((s) => {
      const kept = s.downloadQueue.filter((id) => {
        const st = s.downloads[id]?.state;
        return st === "queued" || st === "connecting" || st === "downloading" || st === "checking";
      });
      const downloads: Record<string, BookDownload> = {};
      for (const id of kept) {
        if (s.downloads[id]) downloads[id] = s.downloads[id];
      }
      return { downloads, downloadQueue: kept };
    }),
}));

async function runDecision(
  deviceId: string,
  action: (deviceId: string) => Promise<SyncStatus>,
  get: () => SyncStoreState,
  set: (partial: Partial<SyncStoreState> | ((s: SyncStoreState) => Partial<SyncStoreState>)) => void,
): Promise<SyncStatus | null> {
  if (!get().status?.enabled) return null;
  try {
    const status = await action(deviceId);
    set((s) => ({ status, preview: s.preview?.deviceId === deviceId ? null : s.preview }));
    notifyForStatus(status, false);
    return status;
  } catch (e) {
    const latest = await sync.status().catch(() => null);
    if (latest) {
      set({ status: latest });
      notifyForStatus(latest, false);
      const peer = latest.peers.find((p) => p.deviceId === deviceId);
      if (!peer || (peer.state !== "firstMerge" && peer.state !== "removals")) {
        set((s) => ({ preview: s.preview?.deviceId === deviceId ? null : s.preview }));
        if (!peer || peer.state === "unpaired") {
          toast.error("Could not sync", { description: errorMessage(e) });
        } else {
          toast("Choice saved", { description: "It will be used at the next sync." });
        }
        return latest;
      }
    }
    throw e;
  }
}

/** Initialise device sync once after the library has loaded, and only inside Tauri. */
export function initSync(): Promise<void> {
  if (!isTauri()) return Promise.resolve();
  return (initPromise ??= startSync().catch((error) => {
    initPromise = null;
    console.warn("Device sync unavailable", error);
  }));
}

async function startSync() {
  let aborted = false;
  const registered: Array<() => void> = [];
  let visListener: (() => void) | null = null;
  const register = (promise: Promise<() => void>) =>
    promise.then((off) => {
      if (aborted) off();
      else registered.push(off);
    });

  try {
    await Promise.all([
      register(
        sync.onStatus((status) => {
          useSync.setState({ status });
          notifyForStatus(status, false);
        }),
      ),
      register(
        sync.onPairing((prompt) => {
          if (useSync.getState().pairingDialogOpen) {
            useSync.setState({ pairingPrompt: prompt });
          }
        }),
      ),
      register(
        sync.onPairingEnded((result) => {
          if (useSync.getState().pairingDialogOpen) {
            useSync.setState({
              pairingPrompt: null,
              pairingEnded: { id: ++pairingEndedSeq, ...result },
            });
          }
        }),
      ),
      register(
        sync.onMergeCompleted((event) => {
          useSync.setState((s) => ({
            mergeCompleted: event,
            preview: s.preview?.kind === "firstMerge" && s.preview.deviceId === event.peerDeviceId ? null : s.preview,
          }));
        }),
      ),
      register(
        sync.onApplied((documents) => {
          scheduleAppliedRefresh(documents);
        }),
      ),
      register(
        sync.onDownload((download) => {
          if (canceledDownloads.has(download.documentId)) {
            if (download.state !== "done") return;
            canceledDownloads.delete(download.documentId);
          }
          if (download.state === "done") {
            const currentAttempt = downloadAttempt.get(download.documentId) ?? 0;
            const existing = downloadCompletions.get(download.documentId);
            if (existing && existing.seq === currentAttempt) {
              existing.sawDoneEvent = true;
              if (existing.sawResolve) downloadCompletions.delete(download.documentId);
              void existing.promise
                .then(() => {
                  if ((downloadAttempt.get(download.documentId) ?? 0) === existing.seq) {
                    useSync.getState().clearDownload(download.documentId);
                  }
                })
                .catch(() => {});
              return;
            }
            useSync.setState((s) => ({
              downloads: { ...s.downloads, [download.documentId]: download },
            }));
            const activeSeq = activeDownloads.get(download.documentId);
            const promise = completeDownload(download.documentId, activeSeq ?? currentAttempt);
            if (activeSeq !== undefined) {
              downloadCompletions.set(download.documentId, {
                seq: activeSeq,
                promise,
                sawResolve: false,
                sawDoneEvent: true,
              });
            }
            void promise.catch(() => {});
            return;
          }
          useSync.setState((s) => ({
            downloads: { ...s.downloads, [download.documentId]: download },
          }));
        }),
      ),
    ]);

    if (typeof document !== "undefined") {
      visListener = () => {
        void handleSyncVisibilityChange();
      };
      document.addEventListener("visibilitychange", visListener);
    }

    const status = await sync.status();
    unlisteners = registered;
    visibilityListener = visListener;
    useSync.setState({ status });
    notifyForStatus(status, true);
    if (status.enabled && typeof document !== "undefined") {
      void sync.setActive(document.visibilityState === "visible").catch(() => {});
    }
  } catch (error) {
    aborted = true;
    for (const off of registered) off();
    if (visListener && typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", visListener);
    }
    throw error;
  }
}

/** Tear down listeners and reset module state (used in tests). */
export function resetSyncStore() {
  clearTimeout(appliedTimer);
  appliedTimer = undefined;
  pendingAppliedDocs = undefined;
  for (const off of unlisteners) off();
  unlisteners = [];
  if (visibilityListener && typeof document !== "undefined") {
    document.removeEventListener("visibilitychange", visibilityListener);
    visibilityListener = null;
  }
  initPromise = null;
  pairingEndedSeq = 0;
  previewRequestSeq = 0;
  startupNoticesChecked = false;
  notifiedRestore = false;
  devicesScreenOpen = false;
  turnedOnToAdd = false;
  notifiedFirstMerge.clear();
  notifiedRemovals.clear();
  canceledDownloads.clear();
  downloadAttempt.clear();
  activeDownloads.clear();
  downloadCompletions.clear();
  useSync.setState(initialState());
}
