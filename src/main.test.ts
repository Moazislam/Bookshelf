import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { load, loadAll, render } = vi.hoisted(() => ({ load: vi.fn(), loadAll: vi.fn(), render: vi.fn() }));
vi.mock("./App", () => ({ default: () => null }));
vi.mock("react-dom/client", () => ({ default: { createRoot: () => ({ render }) } }));
vi.mock("./stores/library", () => ({ useLibrary: { getState: () => ({ loadAll }) } }));
vi.mock("./stores/settings", () => ({ useSettings: { getState: () => ({ load }) } }));

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  const document = { documentElement: { style: {} }, getElementById: () => ({}) };
  vi.stubGlobal("document", document);
  vi.stubGlobal("window", { document, __TAURI_INTERNALS__: {}, addEventListener: vi.fn(), setTimeout });
  vi.stubGlobal("navigator", { userAgent: "Android" });
  load.mockResolvedValue(undefined);
  loadAll.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("mounts immediately after both Android reads resolve, without waiting for the fallback", async () => {
  let finish!: () => void;
  load.mockReturnValueOnce(new Promise<void>((resolve) => (finish = resolve)));
  await import("./main");
  expect(loadAll).toHaveBeenCalledOnce();
  expect(render).not.toHaveBeenCalled();
  finish();
  await vi.advanceTimersByTimeAsync(0);
  expect(render).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(300);
  expect(render).toHaveBeenCalledOnce();
});

it("mounts once at the deadline even if Android library loading finishes late", async () => {
  let finish!: () => void;
  loadAll.mockReturnValueOnce(new Promise<void>((resolve) => (finish = resolve)));
  await import("./main");
  expect(load).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(249);
  expect(render).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(render).toHaveBeenCalledOnce();
  finish();
  await vi.advanceTimersByTimeAsync(0);
  expect(render).toHaveBeenCalledOnce();
});

it("mounts immediately on desktop even with a pending read", async () => {
  vi.stubGlobal("navigator", { userAgent: "Windows" });
  loadAll.mockReturnValueOnce(new Promise(() => {}));
  await import("./main");
  expect(render).toHaveBeenCalledOnce();
});

it("mounts a browser preview without requesting native data", async () => {
  vi.stubGlobal("window", { addEventListener: vi.fn() });
  await import("./main");
  expect(load).not.toHaveBeenCalled();
  expect(loadAll).not.toHaveBeenCalled();
  expect(render).toHaveBeenCalledOnce();
});
