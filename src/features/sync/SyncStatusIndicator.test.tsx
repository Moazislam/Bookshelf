// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui";
import type { SyncPeer, SyncStatus } from "@/services/sync";
import { resetSyncStore, useSync } from "@/stores/sync";
import { syncIndicatorState } from "./helpers";
import { SyncIndicatorBadge, SyncStatusIndicator } from "./SyncStatusIndicator";

const basePeer = (overrides: Partial<SyncPeer> = {}): SyncPeer => ({
  deviceId: "p1",
  name: "My Phone",
  platform: "android",
  lastSyncAt: 1700000000000,
  state: "idle",
  message: null,
  removals: 0,
  ...overrides,
});

const baseStatus = (overrides: Partial<SyncStatus> = {}): SyncStatus => ({
  enabled: true,
  supportsListening: true,
  deviceName: "Desk PC",
  port: 51234,
  addresses: ["192.168.1.12"],
  pairingOpen: false,
  restorePending: false,
  peers: [],
  ...overrides,
});

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  resetSyncStore();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("syncIndicatorState and SyncStatusIndicator", () => {
  it("returns null when disabled or with no paired devices", () => {
    expect(syncIndicatorState(null)).toBeNull();
    expect(syncIndicatorState(baseStatus({ enabled: false, peers: [basePeer()] }))).toBeNull();
    expect(syncIndicatorState(baseStatus({ peers: [] }))).toBeNull();
  });

  it("distinguishes needsYou, syncing, problem, notConnected and synced", () => {
    expect(syncIndicatorState(baseStatus({ restorePending: true }))).toBe("needsYou");
    expect(syncIndicatorState(baseStatus({ peers: [basePeer({ state: "firstMerge" })] }))).toBe("needsYou");
    expect(syncIndicatorState(baseStatus({ peers: [basePeer({ state: "removals" })] }))).toBe("needsYou");
    expect(syncIndicatorState(baseStatus({ peers: [basePeer({ state: "unpaired" })] }))).toBe("needsYou");
    expect(syncIndicatorState(baseStatus({ peers: [basePeer({ state: "syncing" }), basePeer({ deviceId: "p2", state: "error" })] }))).toBe(
      "syncing",
    );
    expect(syncIndicatorState(baseStatus({ peers: [basePeer({ state: "error" }), basePeer({ deviceId: "p2", state: "idle" })] }))).toBe(
      "problem",
    );
    expect(syncIndicatorState(baseStatus({ peers: [basePeer({ state: "offline" })] }))).toBe("notConnected");
    expect(syncIndicatorState(baseStatus({ peers: [basePeer({ state: "idle", lastSyncAt: null })] }))).toBe("notConnected");
    expect(
      syncIndicatorState(
        baseStatus({ peers: [basePeer({ state: "offline" }), basePeer({ deviceId: "p2", state: "idle", lastSyncAt: 1000 })] }),
      ),
    ).toBe("synced");
  });

  it("renders nothing in the sidebar with no paired devices, and renders icon and text for problem and notConnected", async () => {
    useSync.setState({ status: baseStatus({ peers: [] }) });
    await act(async () =>
      root.render(
        <MemoryRouter>
          <TooltipProvider>
            <SyncStatusIndicator />
          </TooltipProvider>
        </MemoryRouter>,
      ),
    );
    expect(host.textContent).toBe("");

    await act(async () => {
      useSync.setState({ status: baseStatus({ peers: [basePeer({ state: "error" })] }) });
    });
    expect(host.textContent).toContain("Sync problem");
    expect(host.querySelector("svg")).not.toBeNull();

    await act(async () => {
      useSync.setState({ status: baseStatus({ peers: [basePeer({ state: "offline" })] }) });
    });
    expect(host.textContent).toContain("Not connected");
    expect(host.querySelector("svg")).not.toBeNull();
  });

  it("renders SyncIndicatorBadge with icon and text for each state", async () => {
    for (const [state, text] of [
      ["needsYou", "Needs you"],
      ["syncing", "Syncing…"],
      ["problem", "Sync problem"],
      ["notConnected", "Not connected"],
      ["synced", "Synced"],
    ] as const) {
      await act(async () => root.render(<SyncIndicatorBadge state={state} />));
      expect(host.textContent).toContain(text);
      expect(host.querySelector("svg")).not.toBeNull();
    }
  });
});
