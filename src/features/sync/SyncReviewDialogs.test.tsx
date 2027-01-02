// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui";
import { sync, type SyncPreview, type SyncStatus } from "@/services/sync";
import { resetSyncStore, useSync } from "@/stores/sync";
import { FirstMergeDialog, MergeCompletedDialog } from "./FirstMergeDialog";
import { RemovalsDialog } from "./RemovalsDialog";
import { RestoreChoiceCard } from "./RestoreChoiceCard";

const toastMock = vi.hoisted(() => Object.assign(vi.fn(), { error: vi.fn(), warning: vi.fn(), success: vi.fn(), dismiss: vi.fn() }));

vi.mock("sonner", () => ({ toast: toastMock }));

const status: SyncStatus = {
  enabled: true,
  supportsListening: true,
  deviceName: "Desk PC",
  port: 51234,
  addresses: ["192.168.1.12"],
  pairingOpen: false,
  restorePending: true,
  peers: [
    {
      deviceId: "phone-1",
      name: "My Phone",
      platform: "android",
      lastSyncAt: null,
      state: "firstMerge",
      message: null,
      removals: 14,
    },
  ],
};

const previewData: SyncPreview = {
  booksAdded: ["Book 1", "Book 2", "Book 3", "Book 4", "Book 5", "Book 6"],
  addedCount: 17,
  booksMatched: 4,
  booksRemoved: ["Old 1", "Old 2", "Old 3", "Old 4", "Old 5"],
  removedCount: 14,
  tagsMerged: ["History", "Science"],
  tagsMergedCount: 2,
};

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  toastMock.mockClear();
  toastMock.dismiss.mockClear();
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.spyOn(sync, "approve").mockResolvedValue({ ...status, peers: [{ ...status.peers[0], state: "idle" }] });
  vi.spyOn(sync, "keepBooks").mockResolvedValue({ ...status, peers: [{ ...status.peers[0], state: "idle", removals: 0 }] });
  vi.spyOn(sync, "resolveRestore").mockResolvedValue({ ...status, restorePending: false });
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  resetSyncStore();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function buttonByText(text: string) {
  return [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === text);
}

describe("FirstMergeDialog, RemovalsDialog and RestoreChoiceCard", () => {
  it("renders first sync summary with overflow count and approves on Combine libraries", async () => {
    useSync.setState({
      status,
      preview: { deviceId: "phone-1", kind: "firstMerge", data: previewData, loading: false, error: null },
    });
    await act(async () =>
      root.render(
        <TooltipProvider>
          <FirstMergeDialog />
        </TooltipProvider>,
      ),
    );

    const text = document.body.textContent ?? "";
    expect(text).toContain("17 books will be added");
    expect(text).toContain("and 12 more");
    expect(text).toContain("4 books are on both devices");
    expect(text).toContain("BookShelf saves a copy of your library first.");
    expect(text).toContain("Each device asks for its own library.");

    await act(async () => {
      buttonByText("Combine libraries")!.click();
    });
    expect(sync.approve).toHaveBeenCalledWith("phone-1");
  });

  it("focuses Keep books first in RemovalsDialog and calls keepBooks or approve", async () => {
    useSync.setState({
      status,
      preview: { deviceId: "phone-1", kind: "removals", data: previewData, loading: false, error: null },
    });
    await act(async () =>
      root.render(
        <TooltipProvider>
          <RemovalsDialog />
        </TooltipProvider>,
      ),
    );

    const text = document.body.textContent ?? "";
    expect(text).toContain("My Phone removed 14 books. Remove them here too?");
    expect(text).toContain("The original files stay on this device.");
    expect(text).toContain("Old 1");
    expect(text).toContain("and 9 more");

    const keepBtn = buttonByText("Keep books")!;
    expect(document.activeElement).toBe(keepBtn);

    await act(async () => {
      keepBtn.click();
    });
    expect(sync.keepBooks).toHaveBeenCalledWith("phone-1");
  });

  it("resolves restored library choice with merge or replace", async () => {
    useSync.setState({ status });
    await act(async () => root.render(<RestoreChoiceCard />));

    expect(host.textContent).toContain("This library was restored from a backup. How should your other devices treat it?");

    await act(async () => {
      buttonByText("Combine with my other devices")!.click();
    });
    expect(sync.resolveRestore).toHaveBeenCalledWith("merge");

    await act(async () => {
      buttonByText("Use this library everywhere")!.click();
    });
    expect(sync.resolveRestore).toHaveBeenCalledWith("replace");
  });

  it("closes the dialog and shows Choice saved when approve rejects after recording the choice", async () => {
    vi.mocked(sync.approve).mockRejectedValueOnce(new Error("My Phone is not reachable."));
    vi.spyOn(sync, "status").mockResolvedValueOnce({
      ...status,
      restorePending: false,
      peers: [{ ...status.peers[0], state: "offline" }],
    });

    useSync.setState({
      status: { ...status, restorePending: false },
      preview: { deviceId: "phone-1", kind: "firstMerge", data: previewData, loading: false, error: null },
    });
    await act(async () =>
      root.render(
        <TooltipProvider>
          <FirstMergeDialog />
        </TooltipProvider>,
      ),
    );

    await act(async () => {
      buttonByText("Combine libraries")!.click();
    });

    expect(sync.status).toHaveBeenCalledOnce();
    expect(useSync.getState().preview).toBeNull();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(toastMock).toHaveBeenCalledWith("Choice saved", { description: "It will be used at the next sync." });
  });

  it("keeps the dialog open with an error when keepBooks rejects and the decision is still waiting", async () => {
    vi.mocked(sync.keepBooks).mockRejectedValueOnce(new Error("Temporary database error"));
    vi.spyOn(sync, "status").mockResolvedValueOnce({
      ...status,
      restorePending: false,
      peers: [{ ...status.peers[0], state: "removals" }],
    });

    useSync.setState({
      status: { ...status, restorePending: false, peers: [{ ...status.peers[0], state: "removals" }] },
      preview: { deviceId: "phone-1", kind: "removals", data: previewData, loading: false, error: null },
    });
    await act(async () =>
      root.render(
        <TooltipProvider>
          <RemovalsDialog />
        </TooltipProvider>,
      ),
    );

    await act(async () => {
      buttonByText("Keep books")!.click();
    });

    expect(useSync.getState().preview).not.toBeNull();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Temporary database error");
  });

  it("closes RemovalsDialog when keepBooks rejects after recording the choice", async () => {
    vi.mocked(sync.keepBooks).mockRejectedValueOnce(new Error("My Phone is not reachable."));
    vi.spyOn(sync, "status").mockResolvedValueOnce({
      ...status,
      restorePending: false,
      peers: [{ ...status.peers[0], state: "offline", removals: 0 }],
    });

    useSync.setState({
      status: { ...status, restorePending: false, peers: [{ ...status.peers[0], state: "removals" }] },
      preview: { deviceId: "phone-1", kind: "removals", data: previewData, loading: false, error: null },
    });
    await act(async () =>
      root.render(
        <TooltipProvider>
          <RemovalsDialog />
        </TooltipProvider>,
      ),
    );

    await act(async () => {
      buttonByText("Keep books")!.click();
    });

    expect(useSync.getState().preview).toBeNull();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(toastMock).toHaveBeenCalledWith("Choice saved", { description: "It will be used at the next sync." });
  });

  it("shows both libraries' counts on the phone when peerPreview is available", async () => {
    const phoneStatus: SyncStatus = {
      ...status,
      supportsListening: false,
      deviceName: "Pixel 9",
      peers: [{ ...status.peers[0], name: "Home PC", platform: "windows", removals: 0 }],
    };
    useSync.setState({
      status: phoneStatus,
      preview: {
        deviceId: "phone-1",
        kind: "firstMerge",
        data: { ...previewData, removedCount: 0, booksRemoved: [], peerPreview: { added: 3, matched: 4, removed: 0, tagsMerged: 2 } },
        loading: false,
        error: null,
      },
    });
    await act(async () =>
      root.render(
        <TooltipProvider>
          <FirstMergeDialog />
        </TooltipProvider>,
      ),
    );
    const text = document.body.textContent ?? "";
    expect(text).toContain("This phone");
    expect(text).toContain("17 books added");
    expect(text).toContain("Home PC");
    expect(text).toContain("3 books added");
    expect(text).toContain("Both devices save a copy first.");
  });

  it("shows waiting state on PC when phone is combining and displays MergeCompletedDialog with Undo", async () => {
    useSync.setState({
      status: { ...status, restorePending: false },
      preview: {
        deviceId: "phone-1",
        kind: "firstMerge",
        data: { ...previewData, removedCount: 0, booksRemoved: [], peerPreview: { added: 12, matched: 4, removed: 0, tagsMerged: 0 } },
        loading: false,
        error: null,
      },
    });
    await act(async () =>
      root.render(
        <TooltipProvider>
          <FirstMergeDialog />
          <MergeCompletedDialog />
        </TooltipProvider>,
      ),
    );
    expect(document.body.textContent).toContain("Connected to My Phone");
    expect(document.body.textContent).toContain("Finish on your phone.");

    await act(async () => {
      useSync.setState({
        preview: null,
        mergeCompleted: {
          backupId: "b1",
          peerDeviceId: "phone-1",
          peerName: "My Phone",
          booksAdded: 3,
          booksMatched: 4,
          booksRemoved: 0,
        },
      });
    });
    expect(document.body.textContent).toContain("Libraries combined");
    expect(document.body.textContent).toContain("3 books added here.");
    expect(buttonByText("Undo")).toBeDefined();
    expect(buttonByText("Done")).toBeDefined();
  });
});
