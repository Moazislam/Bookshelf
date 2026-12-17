// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { openPdf, type PDFDocumentProxy } from "@/services/pdf";
import { createMarginDetector } from "./margins";

vi.mock("@/services/pdf", () => ({ openPdf: vi.fn() }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(openPdf).mockReset();
});

function book(columns: number[][]) {
  const data = new Uint8ClampedArray(400 * 500 * 4);
  const context = { getImageData: () => ({ data }) };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as unknown as CanvasRenderingContext2D);

  const cancel = vi.fn();
  const cleanup = vi.fn();
  const getViewport = vi.fn(() => ({ width: 100, height: 50, rotation: 90 }));
  const render = vi.fn(({ canvas }: { canvas: HTMLCanvasElement }) => {
    expect([canvas.width, canvas.height]).toEqual([400, 500]);
    return { promise: Promise.resolve(), cancel };
  });
  const getPage = vi.fn(async (n: number) => {
    expect(cleanup).toHaveBeenCalledTimes(n - 1);
    data.fill(255);
    for (const x of columns[n - 1]) data[(499 * 400 + x) * 4] = 0;
    return { getViewport, render, cleanup };
  });
  const source = {
    numPages: columns.length,
    fingerprints: ["original", null],
    loadingTask: { destroy: vi.fn(), destroyed: false },
  };
  const pdf = { ...source, getPage, loadingTask: { destroy: vi.fn() } };
  vi.mocked(openPdf).mockResolvedValue(pdf as unknown as PDFDocumentProxy);
  const detector = createMarginDetector({ id: "book", fileSize: 100 }, source as unknown as PDFDocumentProxy);
  const progress = vi.fn();
  const controller = new AbortController();
  const run = () => detector.detect(controller.signal, progress);
  return { run, detector, controller, progress, source, pdf, getPage, getViewport, render, cancel, cleanup };
}

it("checks distant pages in order on one private canvas using each native viewport", async () => {
  const pages = Array.from({ length: 24 }, () => [80, 319]);
  pages[0] = [];
  pages[23] = [72, 375];
  const { run, getPage, getViewport, render, cleanup, source, pdf, progress } = book(pages);
  expect(openPdf).not.toHaveBeenCalled();
  expect(await run()).toBe(4);
  expect(getPage).toHaveBeenCalledTimes(24);
  expect(getViewport).toHaveBeenCalledWith({ scale: 1 });
  expect(render).toHaveBeenCalledWith(expect.objectContaining({ transform: [4, 0, 0, 10, 0, 0] }));
  const canvases = render.mock.calls.map(([args]) => args.canvas);
  expect(new Set(canvases).size).toBe(1);
  expect(canvases[0].width).toBe(0);
  expect(progress.mock.calls).toEqual(Array.from({ length: 25 }, (_, i) => [i, 24]));
  expect(cleanup).toHaveBeenCalledTimes(24);
  expect(pdf.loadingTask.destroy).toHaveBeenCalledOnce();
  expect(source.loadingTask.destroy).not.toHaveBeenCalled();
});

it("skips blanks, defaults all-blank books to zero and stops when no trim is safe", async () => {
  expect(await book([[], [80, 319], []]).run()).toBe(18);
  expect(await book([[], []]).run()).toBe(0);
  const { run, getPage } = book([[80], [399], [90]]);
  expect(await run()).toBe(0);
  expect(getPage).toHaveBeenCalledTimes(2);
});

it("discards a partial result when rendering fails", async () => {
  const { run, render, cancel, cleanup, pdf, progress } = book([[80], [24]]);
  render.mockImplementationOnce(() => ({ promise: Promise.resolve(), cancel }));
  render.mockImplementationOnce(() => ({ promise: Promise.reject(new Error("render failed")), cancel }));
  await expect(run()).rejects.toThrow("render failed");
  expect(progress).toHaveBeenLastCalledWith(1, 2);
  expect(cleanup).toHaveBeenCalledTimes(2);
  expect(pdf.loadingTask.destroy).toHaveBeenCalledOnce();
});

it("keeps the scan's result and error when closing the private copy fails", async () => {
  const ok = book([[], [80, 319], []]);
  ok.pdf.loadingTask.destroy.mockRejectedValueOnce(new Error("worker gone"));
  expect(await ok.run()).toBe(18);

  const failed = book([[80], [24]]);
  failed.render.mockImplementationOnce(() => ({ promise: Promise.reject(new Error("render failed")), cancel: failed.cancel }));
  failed.pdf.loadingTask.destroy.mockRejectedValueOnce(new Error("worker gone"));
  await expect(failed.run()).rejects.toThrow("render failed");
});

it("interrupts a stalled page request on a local range failure", async () => {
  const { run, getPage, pdf } = book([[80], [24]]);
  getPage.mockImplementationOnce(() => {
    queueMicrotask(() => vi.mocked(openPdf).mock.calls[0][1]?.(new Error("range failed")));
    return new Promise(() => {});
  });
  await expect(run()).rejects.toThrow("range failed");
  expect(pdf.loadingTask.destroy).toHaveBeenCalledOnce();
});

it("cancels an in-flight render and never reports a partial recommendation", async () => {
  const { run, controller, render, cancel, cleanup, progress, pdf } = book([[80], [24]]);
  render.mockImplementationOnce(() => {
    queueMicrotask(() => controller.abort());
    return { promise: new Promise(() => {}), cancel };
  });
  await expect(run()).rejects.toMatchObject({ name: "AbortError" });
  expect(cancel).toHaveBeenCalledOnce();
  expect(progress).toHaveBeenCalledTimes(1);
  expect(cleanup).toHaveBeenCalledOnce();
  expect(pdf.loadingTask.destroy).toHaveBeenCalledOnce();
});

it("releases a late PDF after a scan is superseded while opening", async () => {
  const { run, render } = book([[80]]);
  let resolve!: (pdf: PDFDocumentProxy) => void;
  vi.mocked(openPdf).mockReturnValueOnce(new Promise((done) => (resolve = done)));
  const first = run();
  const second = run();
  await expect(first).rejects.toMatchObject({ name: "AbortError" });
  const destroy = vi.fn();
  resolve({ loadingTask: { destroy } } as unknown as PDFDocumentProxy);
  expect(await second).toBe(18);
  expect(destroy).toHaveBeenCalledOnce();
  expect(render).toHaveBeenCalledOnce();
});

it("rejects a changed file or closed reader, even when the page count matches", async () => {
  const { run, pdf, source, render } = book([[80]]);
  pdf.fingerprints = ["relinked", null];
  await expect(run()).rejects.toThrow("PDF changed");
  expect(render).not.toHaveBeenCalled();
  source.loadingTask.destroyed = true;
  await expect(run()).rejects.toMatchObject({ name: "AbortError" });
  expect(openPdf).toHaveBeenCalledOnce();
});
