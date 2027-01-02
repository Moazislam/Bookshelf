// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui";
import { api } from "@/services/api";
import { sync, type SyncStatus } from "@/services/sync";
import { useLibrary } from "@/stores/library";
import { resetSyncStore, useSync } from "@/stores/sync";
import type { Document } from "@/types";
import { DownloadQueueBar } from "./DownloadQueueBar";

const docs = [
  { id: "r1", title: "Dune", remoteOnly: true, missing: true } as Document,
  { id: "r2", title: "Foundation", remoteOnly: true, missing: true } as Document,
];

const enabledStatus: SyncStatus = {
  enabled: true,
  supportsListening: false,
  deviceName: "Pixel 9",
  port: null,
  addresses: [],
  pairingOpen: false,
  restorePending: false,
  peers: [{ deviceId: "pc", name: "Home PC", platform: "windows", lastSyncAt: Date.now(), state: "idle", message: null, removals: 0 }],
};

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  useLibrary.getState().upsertDocuments(docs);
  useSync.setState({ status: enabledStatus });
  vi.spyOn(api, "listDocuments").mockResolvedValue(docs);
  vi.spyOn(api, "listCollections").mockResolvedValue([]);
  vi.spyOn(api, "listTags").mockResolvedValue([]);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  useLibrary.getState().dropDocuments(["r1", "r2"]);
  resetSyncStore();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("DownloadQueueBar and multi-select queue", () => {
  it("queues multiple books, supports cancel and retry failed", async () => {
    let finishFirst!: () => void;
    const downloadSpy = vi
      .spyOn(sync, "downloadBook")
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finishFirst = resolve;
          }),
      )
      .mockRejectedValueOnce(new Error("Home PC is not reachable."))
      .mockResolvedValueOnce(undefined);
    vi.spyOn(sync, "cancelDownload").mockResolvedValue(undefined);

    await act(async () =>
      root.render(
        <TooltipProvider>
          <DownloadQueueBar />
        </TooltipProvider>,
      ),
    );
    expect(host.textContent).toBe("");

    await act(async () => {
      useSync.getState().downloadBooks(["r1", "r2"]);
    });

    expect(host.textContent).toContain("Downloading 2 books · Dune");
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="Show download queue"]')!.click();
    });
    expect(host.textContent).toContain("Foundation");
    expect(host.textContent).toContain("Queued");

    // Finish first book -> second runs and fails -> Retry failed retries only the failed book.
    await act(async () => {
      finishFirst();
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(host.textContent).toContain("1 download failed");
    const retryFailed = [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes("Retry failed"))!;
    await act(async () => {
      retryFailed.click();
    });
    expect(downloadSpy).toHaveBeenCalledTimes(3);
    expect(downloadSpy).toHaveBeenLastCalledWith("r2");
  });
});
