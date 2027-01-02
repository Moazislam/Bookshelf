// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui";
import { useReader } from "@/features/reading/store";
import { api } from "@/services/api";
import { sync, type SyncStatus } from "@/services/sync";
import { resetSyncStore, useSync } from "@/stores/sync";
import type { Bookmark, Document, Highlight } from "@/types";
import { PositionSyncBar } from "./PositionSyncBar";
import { useReaderSync } from "./useReaderSync";

const book = { id: "doc-1", title: "Book" } as Document;

const enabledStatus: SyncStatus = {
  enabled: true,
  supportsListening: true,
  deviceName: "Desk PC",
  port: 51234,
  addresses: ["192.168.1.12"],
  pairingOpen: false,
  restorePending: false,
  peers: [],
};

let host: HTMLDivElement;
let root: Root;

function Harness({ doc, ready }: { doc: Document; ready: boolean }) {
  const { syncedPosition, barDismissed, dismissBar, clearSyncedPosition } = useReaderSync(doc.id, ready);
  return (
    <>
      {syncedPosition && !barDismissed && <PositionSyncBar notice={syncedPosition} onGo={clearSyncedPosition} onClose={dismissBar} />}
      {syncedPosition && barDismissed && <div data-testid="menu-jump">{syncedPosition.locator}</div>}
    </>
  );
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  useSync.setState({ status: enabledStatus });
  useReader.setState({ doc: book, location: { locator: "page:10", progress: 0.1, label: "10" }, highlights: [], bookmarks: [] });
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  useReader.getState().reset(null);
  resetSyncStore();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("PositionSyncBar and useReaderSync", () => {
  it("shows the synced percentage and device name, and wires Go and Close", async () => {
    const onGo = vi.fn();
    const onClose = vi.fn();

    await act(async () =>
      root.render(
        <TooltipProvider>
          <PositionSyncBar
            notice={{ locator: "page:62", progress: 0.62, device: "My Phone", shownAtLocator: "page:10" }}
            onGo={onGo}
            onClose={onClose}
          />
        </TooltipProvider>,
      ),
    );

    expect(host.textContent).toContain("Go to 62%, read on My Phone");

    const goBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === "Go")!;
    const closeBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!;

    await act(async () => {
      goBtn.click();
      closeBtn.click();
    });

    expect(onGo).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("notes when the synced position would move backwards and keeps it for the reader menu when closed", async () => {
    await act(async () =>
      root.render(
        <TooltipProvider>
          <PositionSyncBar
            notice={{ locator: "page:5", progress: 0.41, device: "Pixel 9", shownAtLocator: "page:10", movesBackwards: true }}
            onGo={() => {}}
            onClose={() => {}}
          />
        </TooltipProvider>,
      ),
    );
    expect(host.textContent).toContain("Go back to 41% (earlier), read on Pixel 9");

    vi.spyOn(api, "listHighlights").mockResolvedValue([]);
    vi.spyOn(api, "listBookmarks").mockResolvedValue([]);
    vi.spyOn(api, "getReadingPosition").mockResolvedValue({
      documentId: book.id,
      locator: "page:3",
      progress: 0.03,
      updatedAt: 100,
    });
    vi.spyOn(sync, "positionDevice").mockResolvedValue("Pixel 9");

    await act(async () =>
      root.render(
        <TooltipProvider>
          <Harness doc={book} ready />
        </TooltipProvider>,
      ),
    );
    await act(async () => {
      useSync.setState({ revision: 1, lastApplied: { revision: 1, documents: [book.id] } });
    });
    expect(host.textContent).toContain("Go back to 3% (earlier), read on Pixel 9");
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click();
    });
    expect(host.querySelector('[data-testid="menu-jump"]')?.textContent).toBe("page:3");
  });

  it("shows the bar only when sync.positionDevice returns a device name", async () => {
    vi.spyOn(api, "listHighlights").mockResolvedValue([]);
    vi.spyOn(api, "listBookmarks").mockResolvedValue([]);
    vi.spyOn(api, "getReadingPosition").mockResolvedValue({
      documentId: book.id,
      locator: "page:62",
      progress: 0.62,
      updatedAt: 100,
    });
    const positionDevice = vi.spyOn(sync, "positionDevice").mockResolvedValueOnce(null).mockResolvedValueOnce("My Phone");

    await act(async () =>
      root.render(
        <TooltipProvider>
          <Harness doc={book} ready />
        </TooltipProvider>,
      ),
    );

    // First sync: saved position belongs to this device (positionDevice -> null).
    await act(async () => {
      useSync.setState({ revision: 1, lastApplied: { revision: 1, documents: [book.id] } });
    });
    expect(positionDevice).toHaveBeenCalledTimes(1);
    expect(host.textContent).toBe("");

    // Second sync: saved position came from another device.
    await act(async () => {
      useSync.setState({ revision: 2, lastApplied: { revision: 2, documents: [book.id] } });
    });
    expect(positionDevice).toHaveBeenCalledTimes(2);
    expect(host.textContent).toContain("Go to 62%, read on My Phone");
  });

  it("does not lose a sync refresh when the doc object changes identity, and retries if interrupted before finishing", async () => {
    let resolveHighlights!: (value: Highlight[]) => void;
    const syncedHighlight = { id: "hl-1", documentId: book.id } as Highlight;
    const listHighlights = vi
      .spyOn(api, "listHighlights")
      .mockImplementationOnce(
        () =>
          new Promise<Highlight[]>((resolve) => {
            resolveHighlights = resolve;
          }),
      )
      .mockResolvedValue([syncedHighlight]);
    vi.spyOn(api, "listBookmarks").mockResolvedValue([] as Bookmark[]);
    vi.spyOn(api, "getReadingPosition").mockResolvedValue({
      documentId: book.id,
      locator: "page:10",
      progress: 0.1,
      updatedAt: 100,
    });

    await act(async () =>
      root.render(
        <TooltipProvider>
          <Harness doc={book} ready />
        </TooltipProvider>,
      ),
    );

    await act(async () => {
      useSync.setState({ revision: 1, lastApplied: { revision: 1, documents: [book.id] } });
    });

    // Replace the doc object with a new reference of the same id while the refresh is in flight.
    await act(async () =>
      root.render(
        <TooltipProvider>
          <Harness doc={{ ...book }} ready />
        </TooltipProvider>,
      ),
    );

    await act(async () => {
      resolveHighlights([syncedHighlight]);
    });
    expect(useReader.getState().highlights).toEqual([syncedHighlight]);
    expect(listHighlights).toHaveBeenCalledTimes(1);

    // Now interrupt an in-flight refresh by toggling ready false -> true: the revision must still run when ready returns.
    let resolveInterrupted!: (value: Highlight[]) => void;
    listHighlights.mockImplementationOnce(
      () =>
        new Promise<Highlight[]>((resolve) => {
          resolveInterrupted = resolve;
        }),
    );
    const secondHighlight = { id: "hl-2", documentId: book.id } as Highlight;
    listHighlights.mockResolvedValueOnce([secondHighlight]);

    await act(async () => {
      useSync.setState({ revision: 2, lastApplied: { revision: 2, documents: [book.id] } });
    });
    await act(async () =>
      root.render(
        <TooltipProvider>
          <Harness doc={book} ready={false} />
        </TooltipProvider>,
      ),
    );
    await act(async () => {
      resolveInterrupted([]);
    });
    await act(async () =>
      root.render(
        <TooltipProvider>
          <Harness doc={book} ready />
        </TooltipProvider>,
      ),
    );

    expect(useReader.getState().highlights).toEqual([secondHighlight]);
  });
});
