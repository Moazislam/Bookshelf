// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useQrScanner } from "./useQrScanner";

class FakeWorker {
  static all: FakeWorker[] = [];
  onmessage: ((event: { data: string | null }) => void) | null = null;
  onerror: (() => void) | null = null;
  postMessage = vi.fn();
  terminate = vi.fn();
  constructor() {
    FakeWorker.all.push(this);
  }
}

let host: HTMLDivElement;
let root: Root;
let getUserMedia: ReturnType<typeof vi.fn>;
let track: { stop: ReturnType<typeof vi.fn> };
let scan: ReturnType<typeof useQrScanner>;
let visibility: DocumentVisibilityState;
const onCode = vi.fn();

function Scanner() {
  scan = useQrScanner(onCode);
  return <video ref={scan.video} />;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Worker", FakeWorker);
  FakeWorker.all = [];
  onCode.mockReset();
  track = { stop: vi.fn() };
  getUserMedia = vi.fn(() => Promise.resolve({ getTracks: () => [track] }));
  vi.stubGlobal("navigator", { ...navigator, mediaDevices: { getUserMedia } });
  visibility = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  vi.spyOn(HTMLVideoElement.prototype, "videoWidth", "get").mockReturnValue(1280);
  vi.spyOn(HTMLVideoElement.prototype, "videoHeight", "get").mockReturnValue(720);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage: vi.fn(),
    getImageData: () => ({ data: new Uint8ClampedArray(4), width: 1, height: 1 }),
  } as unknown as null);
  host = document.createElement("div");
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const render = () => act(async () => root.render(<Scanner />));
const read = (text: string | null) => act(async () => FakeWorker.all.at(-1)!.onmessage!({ data: text }));
const changeVisibility = (next: DocumentVisibilityState) =>
  act(async () => {
    visibility = next;
    document.dispatchEvent(new Event("visibilitychange"));
  });

describe("useQrScanner", () => {
  it("skips other codes, then reports a BookShelf code once and stops the camera", async () => {
    vi.useFakeTimers();
    await render();
    expect(scan.phase).toBe("scanning");
    await read("https://example.com");
    expect(scan.foreign).toBe(true);
    expect(onCode).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(100));
    const worker = FakeWorker.all[0];
    expect(worker.postMessage).toHaveBeenCalledTimes(2);

    await read("bookshelf://pair?v=1");
    await read("bookshelf://pair?v=1");
    expect(onCode).toHaveBeenCalledExactlyOnceWith("bookshelf://pair?v=1");
    expect(track.stop).toHaveBeenCalled();
    expect(worker.terminate).toHaveBeenCalled();
  });

  it("stops the camera on close and while hidden, and starts again when visible", async () => {
    await render();
    await changeVisibility("hidden");
    expect(track.stop).toHaveBeenCalledOnce();
    await changeVisibility("visible");
    expect(getUserMedia).toHaveBeenCalledTimes(2);
    expect(scan.phase).toBe("scanning");
    track.stop.mockClear();
    await act(async () => root.render(null));
    expect(track.stop).toHaveBeenCalledOnce();
    expect(FakeWorker.all).toHaveLength(2);
    expect(FakeWorker.all[1].terminate).toHaveBeenCalled();
  });

  it("stops a camera that Android grants after the window closed", async () => {
    let grant!: (stream: unknown) => void;
    getUserMedia.mockReturnValue(new Promise((resolve) => (grant = resolve)));
    await render();
    await act(async () => root.render(null));
    await act(async () => grant({ getTracks: () => [track] }));
    expect(track.stop).toHaveBeenCalledOnce();
    expect(FakeWorker.all).toHaveLength(0);
  });

  it("tells a refusal from a silent block and from a missing camera", async () => {
    const now = vi.spyOn(performance, "now").mockReturnValue(0);
    getUserMedia.mockImplementation(() => {
      now.mockReturnValue(2_000);
      return Promise.reject(new DOMException("", "NotAllowedError"));
    });
    await render();
    expect(scan.phase).toBe("refused");

    getUserMedia.mockRejectedValue(new DOMException("", "NotAllowedError"));
    await act(async () => scan.retry());
    expect(scan.phase).toBe("blocked");

    getUserMedia.mockRejectedValue(new DOMException("", "NotFoundError"));
    await act(async () => scan.retry());
    expect(scan.phase).toBe("unavailable");
  });
});
