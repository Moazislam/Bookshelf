import { afterEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { sync } from "./sync";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), convertFileSrc: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(), emit: vi.fn() }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("forwards startup, settings and pairing commands", async () => {
  await sync.status();
  await sync.setEnabled(true);
  await sync.setDeviceName("Desk");
  await sync.setActive(true);
  await sync.openPairing();
  await sync.cancelPairing();
  await sync.findDevices();
  await sync.pairWith("localhost");
  await sync.answerPairing(false);
  await sync.unpair("peer");
  await sync.requestPermission();
  expect(vi.mocked(invoke).mock.calls).toEqual([
    ["sync_status"],
    ["sync_set_enabled", { on: true }],
    ["sync_set_device_name", { name: "Desk" }],
    ["sync_set_active", { active: true }],
    ["sync_open_pairing"],
    ["sync_cancel_pairing"],
    ["sync_find_devices"],
    ["sync_pair_with", { address: "localhost" }],
    ["sync_answer_pairing", { accept: false }],
    ["sync_unpair", { deviceId: "peer" }],
    ["sync_request_permission"],
  ]);
});

it("uses the Tauri command names and camelCase arguments without logging failures", async () => {
  vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
  await sync.now();
  await sync.preview("peer");
  await sync.approve("peer");
  await sync.keepBooks("peer");
  await sync.resolveRestore("replace");
  await sync.positionDevice("book");
  await sync.downloadBook("book");
  await sync.cancelDownload("book");
  vi.mocked(invoke).mockRejectedValueOnce("Could not reach the other device.");
  await expect(sync.now("peer")).rejects.toBe("Could not reach the other device.");
  expect(vi.mocked(invoke).mock.calls).toEqual([
    ["sync_now", { deviceId: null }],
    ["sync_preview", { deviceId: "peer" }],
    ["sync_approve", { deviceId: "peer" }],
    ["sync_keep_books", { deviceId: "peer" }],
    ["sync_resolve_restore", { choice: "replace" }],
    ["sync_position_device", { documentId: "book" }],
    ["sync_download_book", { documentId: "book" }],
    ["sync_cancel_download", { documentId: "book" }],
    ["sync_now", { deviceId: "peer" }],
  ]);
});

it("delivers the sync event payloads and returns the native unsubscribe function", async () => {
  vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
  const handler = vi.fn();
  const unsubscribe = vi.fn();
  vi.mocked(listen).mockResolvedValue(unsubscribe);
  await sync.onStatus(handler);
  await sync.onPairing(handler);
  await sync.onPairingEnded(handler);
  await sync.onDownload(handler);
  expect(await sync.onApplied(handler)).toBe(unsubscribe);
  const calls = vi.mocked(listen).mock.calls;
  expect(calls.map(([name]) => name)).toEqual(["sync-status", "sync-pairing", "sync-pairing-ended", "sync-download", "sync-applied"]);
  calls[3]?.[1]({ event: "sync-download", id: 1, payload: { documentId: "book", state: "done" } });
  expect(handler).toHaveBeenCalledWith({ documentId: "book", state: "done" });
  calls.at(-1)?.[1]({ event: "sync-applied", id: 1, payload: { documents: ["book"] } });
  expect(handler).toHaveBeenCalledWith(["book"]);
});
