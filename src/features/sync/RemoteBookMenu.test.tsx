// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DocumentMenu } from "@/components/library/DocumentMenu";
import { TooltipProvider } from "@/components/ui";
import type { SyncStatus } from "@/services/sync";
import { useLibrary } from "@/stores/library";
import { resetSyncStore, useSync } from "@/stores/sync";
import type { Document } from "@/types";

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

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => Object.assign(new EventTarget(), { matches: true }));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  useLibrary.getState().upsertDocuments([remoteDoc]);
  useSync.setState({ status: onePeerStatus });
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  useLibrary.getState().dropDocuments([remoteDoc.id]);
  resetSyncStore();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("remote-only DocumentMenu (phone sheet)", () => {
  it("shows Download and Locate file while hiding Show in folder and Remove and delete file", async () => {
    const router = createMemoryRouter(
      [
        {
          path: "/",
          element: (
            <DocumentMenu doc={remoteDoc} className="">
              {(menu) => <div>{menu}</div>}
            </DocumentMenu>
          ),
        },
      ],
      { initialEntries: ["/"] },
    );

    await act(async () =>
      root.render(
        <TooltipProvider>
          <RouterProvider router={router} />
        </TooltipProvider>,
      ),
    );

    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="More actions"]')!.click();
    });

    const menuText = document.body.textContent ?? "";
    expect(menuText).toContain("Download");
    expect(menuText).toContain("Locate file…");
    expect(menuText).toContain("Remove from library");
    expect(menuText).not.toContain("Show in folder");
    expect(menuText).not.toContain("Remove and delete file");
    expect(menuText).not.toContain("Send to Desk PC");
  });

  it("shows Send to <device> for local books on a computer", async () => {
    const localDoc: Document = { ...remoteDoc, id: "local-1", remoteOnly: false, missing: false, path: "/books/local.epub" };
    useLibrary.getState().upsertDocuments([localDoc]);
    const router = createMemoryRouter(
      [
        {
          path: "/",
          element: (
            <DocumentMenu doc={localDoc} className="">
              {(menu) => <div>{menu}</div>}
            </DocumentMenu>
          ),
        },
      ],
      { initialEntries: ["/"] },
    );

    await act(async () =>
      root.render(
        <TooltipProvider>
          <RouterProvider router={router} />
        </TooltipProvider>,
      ),
    );

    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="More actions"]')!.click();
    });

    expect(document.body.textContent).toContain("Send to Desk PC");
    useLibrary.getState().dropDocuments([localDoc.id]);
  });
});
