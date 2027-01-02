// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui";
import { sync, type SyncPeer, type SyncStatus } from "@/services/sync";
import { DEFAULT_SETTINGS, useSettings } from "@/stores/settings";
import { resetSyncStore, useSync } from "@/stores/sync";
import { SyncHomeCard, SyncSidebarEntry } from "./SyncEntry";

const off: SyncStatus = {
  enabled: false,
  supportsListening: false,
  deviceName: "My Phone",
  port: null,
  addresses: [],
  pairingOpen: false,
  restorePending: false,
  peers: [],
};
const peer = { deviceId: "desk-1", name: "Desk PC", state: "idle" } as SyncPeer;

let host: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  root = createRoot(host);
  vi.spyOn(sync, "setEnabled").mockImplementation((on) => Promise.resolve({ ...off, enabled: on }));
  vi.spyOn(sync, "setActive").mockResolvedValue(undefined);
  useSettings.setState({ values: { ...DEFAULT_SETTINGS } });
  await act(async () =>
    root.render(
      <TooltipProvider>
        <SyncHomeCard />
        <SyncSidebarEntry />
      </TooltipProvider>,
    ),
  );
});

afterEach(async () => {
  await act(async () => root.unmount());
  resetSyncStore();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const show = (status: Partial<SyncStatus>) => act(async () => useSync.setState({ status: { ...off, ...status } }));

describe("sync entry points", () => {
  it("show until a device is paired, with the card only on a phone", async () => {
    expect(host.textContent).toBe("");
    await show({});
    expect(host.querySelector("section")).not.toBeNull();
    await show({ supportsListening: true });
    expect(host.textContent).toBe("Sync with phone");
    await show({ restorePending: true });
    expect(host.textContent).toBe("");
    await show({ peers: [peer] });
    expect(host.textContent).toBe("");
  });

  it("hides the card for good when dismissed", async () => {
    const set = vi.spyOn(useSettings.getState(), "set").mockImplementation(() => undefined as never);
    useSettings.setState({ set });
    await show({});
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Hide sync card"]')!.click());
    expect(set).toHaveBeenCalledWith("sync.cardHidden", true);
  });

  it("turns sync on to start and off again only when nothing was added", async () => {
    await show({});
    await act(async () => useSync.getState().startAddingDevice());
    expect(sync.setEnabled).toHaveBeenCalledWith(true);
    expect(useSync.getState().addingDevice).toBe(true);

    const status = vi.spyOn(sync, "status").mockResolvedValue({ ...off, enabled: true });
    await act(async () => useSync.getState().stopAddingDevice());
    expect(sync.setEnabled).toHaveBeenLastCalledWith(false);

    await act(async () => useSync.getState().startAddingDevice());
    status.mockResolvedValue({ ...off, enabled: true, peers: [peer] });
    await act(async () => useSync.getState().stopAddingDevice());
    expect(sync.setEnabled).toHaveBeenLastCalledWith(true);
  });

  it("leaves sync on when it was already on", async () => {
    await show({ enabled: true });
    await act(async () => useSync.getState().startAddingDevice());
    await act(async () => useSync.getState().stopAddingDevice());
    expect(sync.setEnabled).not.toHaveBeenCalled();
  });
});
