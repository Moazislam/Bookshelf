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

  it("distinguishes needsYou, syncing, problem, pending, synced and waiting", () => {
    const now = 1_700_005_000_000;
    expect(syncIndicatorState(baseStatus({ restorePending: true }), now)).toBe("needsYou");
    expect(syncIndicatorState(baseStatus({ peers: [basePeer({ state: "firstMerge" })] }), now)).toBe("needsYou");
    expect(syncIndicatorState(baseStatus({ peers: [basePeer({ state: "removals" })] }), now)).toBe("needsYou");
    expect(syncIndicatorState(baseStatus({ peers: [basePeer({ state: "unpaired" })] }), now)).toBe("needsYou");
    // Manual or noticeable syncs show syncing; quick routine checks stay quiet.
    expect(
      syncIndicatorState(
        baseStatus({ peers: [basePeer({ state: "syncing", manualSync: true }), basePeer({ deviceId: "p2", state: "error" })] }),
        now,
      ),
    ).toBe("syncing");
    expect(
      syncIndicatorState(
        baseStatus({ peers: [basePeer({ state: "syncing", manualSync: false, syncStartedAt: now - 500, lastSyncAt: now - 60_000 })] }),
        now,
      ),
    ).toBe("synced");
    expect(
      syncIndicatorState(
        baseStatus({ peers: [basePeer({ state: "syncing", manualSync: false, syncStartedAt: now - 3000, lastSyncAt: now - 60_000 })] }),
        now,
      ),
    ).toBe("syncing");
    expect(
      syncIndicatorState(baseStatus({ peers: [basePeer({ state: "error" }), basePeer({ deviceId: "p2", state: "idle" })] }), now),
    ).toBe("problem");
    // Closed/offline app is normal: shows pending changes or last synced time, never an error.
    expect(syncIndicatorState(baseStatus({ peers: [basePeer({ state: "offline", pendingChanges: 3 })] }), now)).toBe("pending");
    expect(syncIndicatorState(baseStatus({ peers: [basePeer({ state: "offline", lastSyncAt: now - 7_200_000 })] }), now)).toBe("synced");
    expect(syncIndicatorState(baseStatus({ peers: [basePeer({ state: "idle", lastSyncAt: null })] }), now)).toBe("waiting");
  });

  it("renders calm neutral wording for offline peers and pending changes, and red only for fixable problems", async () => {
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
      useSync.setState({
        status: baseStatus({ peers: [basePeer({ state: "offline", lastSyncAt: Date.now() - 7_260_000, pendingChanges: 0 })] }),
      });
    });
    expect(host.textContent).toContain("Synced 2 h ago");
    expect(host.textContent).not.toContain("Not connected");

    await act(async () => {
      useSync.setState({
        status: baseStatus({ peers: [basePeer({ state: "offline", pendingChanges: 3 })] }),
      });
    });
    expect(host.textContent).toContain("3 changes waiting");
    expect(host.querySelector("button")?.getAttribute("aria-label")).toContain("3 changes will sync when My Phone is open");
  });

  it("renders SyncIndicatorBadge with icon and text for each state", async () => {
    for (const [state, text] of [
      ["needsYou", "Needs you"],
      ["syncing", "Syncing…"],
      ["problem", "Sync problem"],
      ["pending", "Waiting to sync"],
      ["waiting", "Waiting"],
      ["synced", "Synced"],
    ] as const) {
      await act(async () => root.render(<SyncIndicatorBadge state={state} />));
      expect(host.textContent).toContain(text);
      expect(host.querySelector("svg")).not.toBeNull();
    }
  });
});
