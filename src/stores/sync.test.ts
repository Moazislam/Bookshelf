// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/services/api";
import { enqueuePdfProcessing } from "@/services/pdfProcessing";
import { sync, type BookDownload, type MergeCompletedEvent, type PairingPrompt, type SyncStatus } from "@/services/sync";
import { useLibrary } from "@/stores/library";
import { useSettings } from "@/stores/settings";
import { registerNoteFlusher } from "@/components/notes/noteFlush";
import { flushReadingPosition } from "@/features/reading/position";
import type { Document } from "@/types";
import { handleSyncVisibilityChange, initSync, resetSyncStore, setDevicesScreenOpen, useSync } from "./sync";

const toastMock = vi.hoisted(() => Object.assign(vi.fn(), { error: vi.fn(), warning: vi.fn(), success: vi.fn(), dismiss: vi.fn() }));

vi.mock("sonner", () => ({ toast: toastMock }));

const listeners = vi.hoisted(() => ({
  status: null as ((s: SyncStatus) => void) | null,
  pairing: null as ((p: PairingPrompt) => void) | null,
  pairingEnded: null as ((r: { paired: boolean; message: string | null }) => void) | null,
  mergeCompleted: null as ((e: MergeCompletedEvent) => void) | null,
  applied: null as ((docs: string[]) => void) | null,
  download: null as ((d: BookDownload) => void) | null,
}));

vi.mock("@/services/api", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/services/api")>();
  return {
    ...real,
    isTauri: () => true,
  };
});

vi.mock("@/features/reading/position", () => ({
  flushReadingPosition: vi.fn(async () => {}),
}));

vi.mock("@/services/pdfProcessing", () => ({
  enqueuePdfProcessing: vi.fn(),
}));

const baseDoc = (overrides: Partial<Document> = {}): Document => ({
  id: "doc-1",
  contentHash: "hash-1",
  path: "/books/sample.pdf",
  format: "pdf",
  fileName: "sample.pdf",
  title: "Sample Book",
  author: null,
  description: null,
  publisher: null,
  published: null,
  language: null,
  fileSize: 1024,
  pageCount: null,
  hasCover: false,
  status: "unread",
  favorite: false,
  progress: 0,
  addedAt: 1000,
  openedAt: null,
  updatedAt: 1000,
  missing: false,
  remoteOnly: false,
  metadataReady: false,
  textIndexed: false,
  textSource: null,
  tagIds: [],
  collectionIds: [],
  highlightCount: 0,
  noteCount: 0,
  ...overrides,
});

const baseStatus = (overrides: Partial<SyncStatus> = {}): SyncStatus => ({
  enabled: true,
  supportsListening: true,
  deviceName: "Desk PC",
  port: 51234,
  addresses: ["192.168.1.10"],
  pairingOpen: false,
  restorePending: false,
  peers: [],
  ...overrides,
});

beforeEach(() => {
  vi.useFakeTimers();
  toastMock.mockClear();
  toastMock.error.mockClear();
  toastMock.warning.mockClear();
  toastMock.success.mockClear();
  toastMock.dismiss.mockClear();
  vi.mocked(enqueuePdfProcessing).mockClear();
  listeners.status = null;
  listeners.pairing = null;
  listeners.pairingEnded = null;
  listeners.mergeCompleted = null;
  listeners.applied = null;
  listeners.download = null;

  vi.spyOn(sync, "status").mockResolvedValue(baseStatus());
  vi.spyOn(sync, "setActive").mockResolvedValue(undefined);
  vi.spyOn(sync, "now").mockResolvedValue(baseStatus());
  vi.spyOn(sync, "onStatus").mockImplementation(async (fn) => {
    listeners.status = fn;
    return () => {
      listeners.status = null;
    };
  });
  vi.spyOn(sync, "onPairing").mockImplementation(async (fn) => {
    listeners.pairing = fn;
    return () => {
      listeners.pairing = null;
    };
  });
  vi.spyOn(sync, "onPairingEnded").mockImplementation(async (fn) => {
    listeners.pairingEnded = fn;
    return () => {
      listeners.pairingEnded = null;
    };
  });
  vi.spyOn(sync, "onMergeCompleted").mockImplementation(async (fn) => {
    listeners.mergeCompleted = fn;
    return () => {
      listeners.mergeCompleted = null;
    };
  });
  vi.spyOn(sync, "onApplied").mockImplementation(async (fn) => {
    listeners.applied = fn;
    return () => {
      listeners.applied = null;
    };
  });
  vi.spyOn(sync, "onDownload").mockImplementation(async (fn) => {
    listeners.download = fn;
    return () => {
      listeners.download = null;
    };
  });
  vi.spyOn(api, "listDocuments").mockResolvedValue([]);
  vi.spyOn(api, "listCollections").mockResolvedValue([]);
  vi.spyOn(api, "listTags").mockResolvedValue([]);
  vi.spyOn(api, "getSettings").mockResolvedValue({ "library.queue": ["book-2", "book-1"] });
  vi.spyOn(api, "setSetting").mockResolvedValue(undefined);
});

afterEach(() => {
  resetSyncStore();
  useSettings.setState((s) => ({ values: { ...s.values, "library.queue": [], "library.extractText": true } }));
  useLibrary.setState({ documents: [], byId: {}, collections: [], tags: [] });
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("sync store", () => {
  it("loads status, handles events, and keeps pairing prompts scoped to the open dialog", async () => {
    await initSync();
    expect(useSync.getState().status?.deviceName).toBe("Desk PC");
    expect(sync.setActive).toHaveBeenCalledWith(true);

    // Incoming pairing outside the dialog is ignored.
    listeners.pairing?.({ code: "123456", deviceName: "Phone", platform: "android" });
    expect(useSync.getState().pairingPrompt).toBeNull();

    useSync.getState().setPairingDialogOpen(true);
    listeners.pairing?.({ code: "123456", deviceName: "Phone", platform: "android" });
    expect(useSync.getState().pairingPrompt).toEqual({ code: "123456", deviceName: "Phone", platform: "android" });

    listeners.status?.(baseStatus({ deviceName: "Study PC" }));
    expect(useSync.getState().status?.deviceName).toBe("Study PC");
  });

  it("coalesces multiple applied events into one refresh and reloads the queue without writing it back", async () => {
    await initSync();
    listeners.applied?.(["doc-1"]);
    listeners.applied?.(["doc-2"]);
    listeners.applied?.(["doc-1", "doc-3"]);

    expect(api.listDocuments).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);

    expect(api.listDocuments).toHaveBeenCalledTimes(1);
    expect(api.listCollections).toHaveBeenCalledTimes(1);
    expect(api.listTags).toHaveBeenCalledTimes(1);
    expect(api.getSettings).toHaveBeenCalledTimes(1);
    expect(api.setSetting).not.toHaveBeenCalled();
    expect(useSettings.getState().values["library.queue"]).toEqual(["book-2", "book-1"]);
    expect(useSync.getState().revision).toBe(1);
    expect(useSync.getState().lastApplied.documents).toEqual(["doc-1", "doc-2", "doc-3"]);
  });

  it("flushes open reading position and open notes before calling setActive(false)", async () => {
    await initSync();
    const order: string[] = [];
    vi.mocked(flushReadingPosition).mockImplementationOnce(async () => {
      order.push("position");
    });
    const unregister = registerNoteFlusher(async () => {
      order.push("note");
    });
    vi.mocked(sync.setActive).mockImplementationOnce(async (active) => {
      order.push(`active:${active}`);
    });
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");

    try {
      await handleSyncVisibilityChange();
    } finally {
      unregister();
    }

    expect(order).toEqual(["position", "note", "active:false"]);
  });

  it("does not call sync commands while sync is disabled", async () => {
    vi.mocked(sync.status).mockResolvedValueOnce(baseStatus({ enabled: false }));
    await initSync();
    expect(sync.setActive).not.toHaveBeenCalled();

    await useSync.getState().syncNow();
    expect(sync.now).not.toHaveBeenCalled();

    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    await handleSyncVisibilityChange();
    expect(sync.setActive).not.toHaveBeenCalled();
  });

  it("ignores late download events and rejections after Cancel until a new download starts", async () => {
    await initSync();
    let rejectDownload!: (err: Error) => void;
    vi.spyOn(sync, "downloadBook").mockImplementationOnce(
      () =>
        new Promise<void>((_, reject) => {
          rejectDownload = reject;
        }),
    );
    vi.spyOn(sync, "cancelDownload").mockResolvedValueOnce(undefined);

    const first = useSync.getState().downloadBook("doc-9");
    await useSync.getState().cancelDownload("doc-9");

    // Late events after cancel must not revive the download.
    listeners.download?.({ documentId: "doc-9", state: "connecting", received: 0, total: 0, message: null });
    listeners.download?.({ documentId: "doc-9", state: "downloading", received: 40, total: 100, message: null });
    listeners.download?.({ documentId: "doc-9", state: "checking", received: 100, total: 100, message: null });
    expect(useSync.getState().downloads["doc-9"]?.state).toBe("canceled");

    // Late rejection must not show as failed.
    rejectDownload(new Error("Download cancelled"));
    expect(await first).toBe(false);
    expect(useSync.getState().downloads["doc-9"]?.state).toBe("canceled");

    // A new start clears the cancel guard and accepts progress events again.
    let resolveSecond!: () => void;
    vi.spyOn(sync, "downloadBook").mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveSecond = resolve;
        }),
    );
    const second = useSync.getState().downloadBook("doc-9");
    listeners.download?.({ documentId: "doc-9", state: "downloading", received: 25, total: 100, message: null });
    expect(useSync.getState().downloads["doc-9"]?.state).toBe("downloading");
    expect(useSync.getState().downloads["doc-9"]?.received).toBe(25);
    resolveSecond();
    expect(await second).toBe(true);
  });

  it("uses fixed toast ids, dismisses them on dialog open or decision change, and suppresses them in Settings > Devices", async () => {
    vi.spyOn(sync, "preview").mockResolvedValue({
      booksAdded: [],
      addedCount: 0,
      booksMatched: 0,
      booksRemoved: ["Old Book"],
      removedCount: 1,
      tagsMerged: [],
      tagsMergedCount: 0,
    });

    vi.mocked(sync.status).mockResolvedValueOnce(
      baseStatus({
        peers: [
          {
            deviceId: "p1",
            name: "My Phone",
            platform: "android",
            lastSyncAt: 1000,
            state: "removals",
            message: null,
            removals: 3,
          },
        ],
      }),
    );
    await initSync();
    expect(toastMock).toHaveBeenCalledWith("My Phone removed 3 books", expect.objectContaining({ id: "sync-removals-p1" }));

    await useSync.getState().openPreview("p1", "removals");
    expect(toastMock.dismiss).toHaveBeenCalledWith("sync-removals-p1");

    // Moving out of removals dismisses the toast too.
    toastMock.dismiss.mockClear();
    listeners.status?.(
      baseStatus({
        peers: [
          {
            deviceId: "p1",
            name: "My Phone",
            platform: "android",
            lastSyncAt: 2000,
            state: "idle",
            message: null,
            removals: 0,
          },
        ],
      }),
    );
    expect(toastMock.dismiss).toHaveBeenCalledWith("sync-removals-p1");

    // While on Settings > Devices, restore toast is suppressed.
    toastMock.mockClear();
    setDevicesScreenOpen(true);
    listeners.status?.(baseStatus({ restorePending: true }));
    expect(toastMock).not.toHaveBeenCalled();
    setDevicesScreenOpen(false);
  });

  it("removes registered listeners when initSync fails at a later step", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const removeEvent = vi.spyOn(document, "removeEventListener");
    vi.mocked(sync.status).mockRejectedValueOnce(new Error("sync backend failed"));

    await initSync();

    expect(listeners.status).toBeNull();
    expect(listeners.pairing).toBeNull();
    expect(listeners.pairingEnded).toBeNull();
    expect(listeners.applied).toBeNull();
    expect(listeners.download).toBeNull();
    expect(removeEvent).toHaveBeenCalledWith("visibilitychange", expect.any(Function));
    warn.mockRestore();
  });

  it("queues a downloaded PDF for processing once across resolve and done events without queuing other PDFs", async () => {
    await initSync();
    const downloadedPdf = baseDoc({ id: "pdf-1", format: "pdf", remoteOnly: false, metadataReady: false, textIndexed: false });
    const failedPdf = baseDoc({ id: "pdf-other", format: "pdf", remoteOnly: false, metadataReady: false, textIndexed: false });
    vi.mocked(api.listDocuments).mockResolvedValue([downloadedPdf, failedPdf]);

    // "done" event arrives before downloadBook resolves.
    let resolveFirst!: () => void;
    vi.spyOn(sync, "downloadBook").mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveFirst = resolve;
        }),
    );
    const first = useSync.getState().downloadBook("pdf-1");
    listeners.download?.({ documentId: "pdf-1", state: "done", received: 100, total: 100, message: null });
    resolveFirst();
    expect(await first).toBe(true);
    expect(enqueuePdfProcessing).toHaveBeenCalledTimes(1);
    expect(enqueuePdfProcessing).toHaveBeenCalledWith(["pdf-1"]);
    expect(useSync.getState().downloads["pdf-1"]).toBeUndefined();

    // downloadBook resolves before the trailing "done" event arrives.
    vi.mocked(enqueuePdfProcessing).mockClear();
    vi.spyOn(sync, "downloadBook").mockResolvedValueOnce(undefined);
    expect(await useSync.getState().downloadBook("pdf-1")).toBe(true);
    listeners.download?.({ documentId: "pdf-1", state: "done", received: 100, total: 100, message: null });
    await vi.advanceTimersByTimeAsync(0);
    expect(enqueuePdfProcessing).toHaveBeenCalledTimes(1);
    expect(enqueuePdfProcessing).toHaveBeenCalledWith(["pdf-1"]);
    expect(useSync.getState().downloads["pdf-1"]).toBeUndefined();

    // Standalone "done" event without a downloadBook call also queues the book.
    vi.mocked(enqueuePdfProcessing).mockClear();
    const backgroundPdf = baseDoc({ id: "pdf-2", format: "pdf", remoteOnly: false, metadataReady: false, textIndexed: false });
    vi.mocked(api.listDocuments).mockResolvedValue([downloadedPdf, failedPdf, backgroundPdf]);
    listeners.download?.({ documentId: "pdf-2", state: "done", received: 100, total: 100, message: null });
    await vi.advanceTimersByTimeAsync(0);
    expect(enqueuePdfProcessing).toHaveBeenCalledTimes(1);
    expect(enqueuePdfProcessing).toHaveBeenCalledWith(["pdf-2"]);
    expect(useSync.getState().downloads["pdf-2"]).toBeUndefined();
  });

  it("does not queue PDF processing for a downloaded EPUB", async () => {
    await initSync();
    const epub = baseDoc({ id: "epub-1", format: "epub", fileName: "book.epub", path: "/books/book.epub", remoteOnly: false });
    vi.mocked(api.listDocuments).mockResolvedValue([epub]);
    vi.spyOn(sync, "downloadBook").mockResolvedValueOnce(undefined);

    expect(await useSync.getState().downloadBook("epub-1")).toBe(true);
    listeners.download?.({ documentId: "epub-1", state: "done", received: 100, total: 100, message: null });
    await vi.advanceTimersByTimeAsync(0);

    expect(enqueuePdfProcessing).not.toHaveBeenCalled();
  });

  it("skips queuing a downloaded PDF when extractText is off and metadata is already ready", async () => {
    await initSync();
    useSettings.setState((s) => ({ values: { ...s.values, "library.extractText": false } }));
    const readyMetaPdf = baseDoc({ id: "pdf-meta", format: "pdf", remoteOnly: false, metadataReady: true, textIndexed: false });
    vi.mocked(api.listDocuments).mockResolvedValue([readyMetaPdf]);
    vi.spyOn(sync, "downloadBook").mockResolvedValueOnce(undefined);

    expect(await useSync.getState().downloadBook("pdf-meta")).toBe(true);
    expect(enqueuePdfProcessing).not.toHaveBeenCalled();

    const noMetaPdf = baseDoc({ id: "pdf-nometa", format: "pdf", remoteOnly: false, metadataReady: false, textIndexed: false });
    vi.mocked(api.listDocuments).mockResolvedValue([readyMetaPdf, noMetaPdf]);
    vi.spyOn(sync, "downloadBook").mockResolvedValueOnce(undefined);

    expect(await useSync.getState().downloadBook("pdf-nometa")).toBe(true);
    expect(enqueuePdfProcessing).toHaveBeenCalledTimes(1);
    expect(enqueuePdfProcessing).toHaveBeenCalledWith(["pdf-nometa"]);
  });

  it("closes the preview dialog and shows an error toast when a decision fails because the device disappeared or was unpaired", async () => {
    vi.spyOn(sync, "preview").mockResolvedValue({
      booksAdded: [],
      addedCount: 0,
      booksMatched: 0,
      booksRemoved: ["Old Book"],
      removedCount: 1,
      tagsMerged: [],
      tagsMergedCount: 0,
    });
    const peerBase = {
      deviceId: "p1",
      name: "My Phone",
      platform: "android",
      lastSyncAt: 1000,
      message: null,
      removals: 1,
    };

    vi.mocked(sync.status).mockResolvedValueOnce(baseStatus({ peers: [{ ...peerBase, state: "removals" }] }));
    await initSync();

    // Device is gone from the peer list after approve fails.
    await useSync.getState().openPreview("p1", "removals");
    expect(useSync.getState().preview?.deviceId).toBe("p1");
    toastMock.mockClear();
    toastMock.error.mockClear();
    vi.spyOn(sync, "approve").mockRejectedValueOnce(new Error("Device was removed"));
    vi.mocked(sync.status).mockResolvedValueOnce(baseStatus({ peers: [] }));

    await useSync.getState().approve("p1");

    expect(useSync.getState().preview).toBeNull();
    expect(toastMock.error).toHaveBeenCalledWith("Could not sync", { description: "Device was removed" });
    expect(toastMock).not.toHaveBeenCalledWith("Choice saved", expect.anything());

    // Device moved to "unpaired" after keepBooks fails.
    await useSync.getState().openPreview("p1", "removals");
    expect(useSync.getState().preview?.deviceId).toBe("p1");
    toastMock.mockClear();
    toastMock.error.mockClear();
    vi.spyOn(sync, "keepBooks").mockRejectedValueOnce(new Error("This device is no longer paired"));
    vi.mocked(sync.status).mockResolvedValueOnce(baseStatus({ peers: [{ ...peerBase, state: "unpaired", removals: 0 }] }));

    await useSync.getState().keepBooks("p1");

    expect(useSync.getState().preview).toBeNull();
    expect(toastMock.error).toHaveBeenCalledWith("Could not sync", { description: "This device is no longer paired" });
    expect(toastMock).not.toHaveBeenCalledWith("Choice saved", expect.anything());

    // Other non-decision states still report "Choice saved".
    useSync.setState({ status: baseStatus({ peers: [{ ...peerBase, state: "firstMerge", removals: 0 }] }) });
    await useSync.getState().openPreview("p1", "firstMerge");
    expect(useSync.getState().preview?.deviceId).toBe("p1");
    toastMock.mockClear();
    toastMock.error.mockClear();
    vi.spyOn(sync, "approve").mockRejectedValueOnce(new Error("Could not reach My Phone"));
    vi.mocked(sync.status).mockResolvedValueOnce(baseStatus({ peers: [{ ...peerBase, state: "offline", removals: 0 }] }));

    await useSync.getState().approve("p1");

    expect(useSync.getState().preview).toBeNull();
    expect(toastMock).toHaveBeenCalledWith("Choice saved", { description: "It will be used at the next sync." });
    expect(toastMock.error).not.toHaveBeenCalled();
  });
});
