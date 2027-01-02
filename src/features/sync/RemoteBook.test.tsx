// @vitest-environment jsdom
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DocumentCard } from "@/components/library/DocumentCard";
import { TooltipProvider } from "@/components/ui";
import { ReadingQueue } from "@/pages/Dashboard/ReadingQueue";
import { api } from "@/services/api";
import { sync, type SyncStatus } from "@/services/sync";
import { useLibrary } from "@/stores/library";
import { useSettings } from "@/stores/settings";
import { resetSyncStore, useSync } from "@/stores/sync";
import type { Document } from "@/types";
import { RemoteReaderState } from "./RemoteReaderState";

vi.mock("@/components/library/DocumentDialogs", () => ({
  requestLibraryRemoval: vi.fn(),
  useDocDialogs: () => ({ openEdit: vi.fn(), openRemove: vi.fn() }),
}));

const remoteDoc: Document = {
  id: "remote-1",
  contentHash: "hash-r1",
  path: "",
  format: "epub",
  fileName: "remote.epub",
  title: "Distant Book",
  author: "Mira Adel",
  description: null,
  publisher: null,
  published: null,
  language: null,
  fileSize: 204800,
  pageCount: 180,
  hasCover: false,
  status: "unread",
  favorite: false,
  progress: 0,
  addedAt: 1,
  openedAt: null,
  updatedAt: 1,
  missing: true,
  remoteOnly: true,
  metadataReady: true,
  textIndexed: false,
  textSource: null,
  tagIds: [],
  collectionIds: [],
  highlightCount: 0,
  noteCount: 0,
};

const onePeerStatus: SyncStatus = {
  enabled: true,
  supportsListening: true,
  deviceName: "Laptop",
  port: 51234,
  addresses: ["192.168.1.5"],
  pairingOpen: false,
  restorePending: false,
  peers: [
    {
      deviceId: "desk",
      name: "Desk PC",
      platform: "windows",
      lastSyncAt: Date.now() - 60000,
      state: "idle",
      message: null,
      removals: 0,
    },
  ],
};

let host: HTMLDivElement;
let root: Root;

function renderWithRouter(element: ReactElement) {
  const router = createMemoryRouter(
    [
      { path: "/", element },
      { path: "/read/:id", element: <div data-testid="reader-route">Reader</div> },
    ],
    { initialEntries: ["/"] },
  );
  return {
    router,
    render: () =>
      act(async () =>
        root.render(
          <TooltipProvider>
            <RouterProvider router={router} />
          </TooltipProvider>,
        ),
      ),
  };
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => Object.assign(new EventTarget(), { matches: false }));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  useLibrary.getState().upsertDocuments([remoteDoc]);
  useSync.setState({ status: onePeerStatus });
  vi.spyOn(api, "listDocuments").mockResolvedValue([remoteDoc]);
  vi.spyOn(api, "listCollections").mockResolvedValue([]);
  vi.spyOn(api, "listTags").mockResolvedValue([]);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  useLibrary.getState().dropDocuments([remoteDoc.id]);
  useSettings.setState((s) => ({ values: { ...s.values, "library.queue": [] } }));
  resetSyncStore();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function buttonByText(text: string) {
  return [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === text);
}

describe("remote-only book UI", () => {
  it("shows device badge on DocumentCard without missing-file error, tracks download progress and cancels", async () => {
    let finishDownload!: () => void;
    vi.spyOn(sync, "downloadBook").mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishDownload = resolve;
        }),
    );
    vi.spyOn(sync, "cancelDownload").mockResolvedValueOnce(undefined);

    await renderWithRouter(<DocumentCard doc={remoteDoc} selected={false} selecting={false} onSelect={() => {}} />).render();

    expect(host.textContent).toContain("On Desk PC");
    expect(host.textContent).not.toContain("File missing");

    await act(async () => {
      buttonByText("Download")!.click();
    });
    expect(sync.downloadBook).toHaveBeenCalledWith(remoteDoc.id);

    await act(async () => {
      useSync.setState({
        downloads: {
          [remoteDoc.id]: { documentId: remoteDoc.id, state: "downloading", received: 45, total: 100, message: null },
        },
      });
    });
    expect(host.textContent).toContain("45%");

    await act(async () => {
      buttonByText("Cancel")!.click();
    });
    expect(sync.cancelDownload).toHaveBeenCalledWith(remoteDoc.id);
    await act(async () => {
      finishDownload();
    });
  });

  it("shows waiting message and Cancel while connecting to a phone, and Checking file while checking", async () => {
    vi.spyOn(sync, "cancelDownload").mockResolvedValue(undefined);

    useSync.setState({
      downloads: {
        [remoteDoc.id]: {
          documentId: remoteDoc.id,
          state: "connecting",
          received: 0,
          total: 0,
          message: "Waiting for My Phone. Open BookShelf on it.",
        },
      },
    });

    await renderWithRouter(
      <>
        <DocumentCard doc={remoteDoc} selected={false} selecting={false} onSelect={() => {}} />
        <RemoteReaderState doc={remoteDoc} onBack={() => {}} onRelinked={() => {}} />
      </>,
    ).render();

    expect(host.textContent).toContain("Waiting for My Phone. Open BookShelf on it.");
    expect(host.textContent).toContain("Waiting…");
    expect(host.textContent).not.toContain("Connecting…");
    expect(buttonByText("Cancel")).toBeDefined();

    await act(async () => {
      useSync.setState({
        downloads: {
          [remoteDoc.id]: { documentId: remoteDoc.id, state: "checking", received: 100, total: 100, message: null },
        },
      });
    });

    expect(host.textContent).toContain("Checking file…");
    expect(host.textContent).toContain("Checking…");
    expect(host.textContent).not.toContain("Downloading… 100%");
  });

  it("starts download automatically when the peer is reachable, and shows Download error page when unreachable", async () => {
    vi.spyOn(sync, "downloadBook").mockRejectedValueOnce(new Error("Desk PC is not reachable. Open BookShelf on it."));

    await renderWithRouter(<RemoteReaderState doc={remoteDoc} onBack={() => {}} onRelinked={() => {}} />).render();

    expect(sync.downloadBook).toHaveBeenCalledWith(remoteDoc.id);
    expect(host.textContent).toContain("On Desk PC");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Open BookShelf on it");
    expect(buttonByText("Try again")).toBeDefined();
  });

  it("shows Download page explaining why without auto-downloading when the peer is offline", async () => {
    const spy = vi.spyOn(sync, "downloadBook").mockResolvedValue(undefined);
    useSync.setState({
      status: { ...onePeerStatus, peers: [{ ...onePeerStatus.peers[0], state: "offline" }] },
    });

    await renderWithRouter(<RemoteReaderState doc={remoteDoc} onBack={() => {}} onRelinked={() => {}} />).render();

    expect(spy).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Open BookShelf on Desk PC on the same Wi-Fi to get this book.");
    expect(buttonByText("Download")).toBeDefined();
  });

  it("starts download from ReadingQueue instead of opening the reader and shows Cancel with progress", async () => {
    let finishDownload!: () => void;
    vi.spyOn(sync, "downloadBook").mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishDownload = resolve;
        }),
    );
    vi.spyOn(sync, "cancelDownload").mockResolvedValueOnce(undefined);
    useSettings.setState((s) => ({ values: { ...s.values, "library.queue": [remoteDoc.id] } }));

    const { router, render } = renderWithRouter(<ReadingQueue />);
    await render();

    await act(async () => {
      host.querySelector<HTMLButtonElement>(`button[aria-label="Download ${remoteDoc.title}"]`)!.click();
    });

    expect(sync.downloadBook).toHaveBeenCalledWith(remoteDoc.id);
    expect(router.state.location.pathname).toBe("/");

    await act(async () => {
      useSync.setState({
        downloads: {
          [remoteDoc.id]: { documentId: remoteDoc.id, state: "downloading", received: 60, total: 100, message: null },
        },
      });
    });

    expect(host.textContent).toContain("60%");
    expect(host.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("60");

    await act(async () => {
      host.querySelector<HTMLButtonElement>(`button[aria-label="Cancel download of ${remoteDoc.title}"]`)!.click();
    });
    expect(sync.cancelDownload).toHaveBeenCalledWith(remoteDoc.id);
    await act(async () => {
      finishDownload();
    });
  });
});
