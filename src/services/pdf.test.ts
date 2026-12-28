import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DocumentInitParameters } from "pdfjs-dist/types/src/display/api";
import { openPdf, pdfjs, type PDFDocumentProxy } from "./pdf";

vi.mock("./api", () => ({ fileUrl: { document: () => "http://bookfile.localhost/doc/book" } }));
vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: {},
  PDFDataRangeTransport: class {
    readonly onDataRange = vi.fn();
  },
  getDocument: vi.fn(),
}));

const small = { id: "book", fileSize: 100 };
const large = { id: "book", fileSize: 7 * 1024 * 1024 };
const read = vi.fn<typeof fetch>();
const getDocument = vi.mocked(pdfjs.getDocument, { partial: true });

beforeEach(() => {
  vi.stubGlobal("fetch", read);
});

afterEach(() => {
  read.mockReset();
  getDocument.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function loadingTask(ready = false) {
  const pdf = {} as PDFDocumentProxy;
  const task = {
    destroyed: false,
    promise: ready ? Promise.resolve(pdf) : new Promise<PDFDocumentProxy>(() => {}),
    destroy: vi.fn(async () => {
      task.destroyed = true;
    }),
  };
  getDocument.mockReturnValue(task);
  return { pdf, task };
}

function stalledFetch(_: RequestInfo | URL, options?: RequestInit) {
  return new Promise<Response>((_, reject) => {
    const signal = options?.signal;
    signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}

function rangeTransport() {
  return (getDocument.mock.calls[0][0] as DocumentInitParameters).range!;
}

it.each([small, large])("aborts an initial file read of $fileSize bytes before creating a PDF task", async (doc) => {
  read.mockImplementation(stalledFetch);
  const controller = new AbortController();
  const opening = openPdf(doc, undefined, controller.signal);
  const assertion = expect(opening).rejects.toMatchObject({ name: "AbortError" });
  expect(read.mock.calls[0][1]?.signal).toBe(controller.signal);
  controller.abort();
  await assertion;
  expect(getDocument).not.toHaveBeenCalled();
});

it("destroys an unfinished PDF load and removes its abort listener", async () => {
  read.mockResolvedValue(new Response(new Uint8Array(32)));
  const { task } = loadingTask();
  const controller = new AbortController();
  const signal = controller.signal;
  const add = vi.spyOn(signal, "addEventListener");
  const remove = vi.spyOn(signal, "removeEventListener");
  const opening = openPdf(small, undefined, signal);
  const assertion = expect(opening).rejects.toMatchObject({ name: "AbortError" });
  await vi.waitFor(() => expect(getDocument).toHaveBeenCalledOnce());
  controller.abort();
  await assertion;
  expect(task.destroy).toHaveBeenCalledOnce();
  expect(remove).toHaveBeenCalledWith("abort", add.mock.calls[0][1]);
});

it("aborts a stalled range during PDF.js startup without reporting a read failure", async () => {
  read.mockResolvedValueOnce(new Response(new Uint8Array(32))).mockImplementation(stalledFetch);
  const { task } = loadingTask();
  const controller = new AbortController();
  const onFailure = vi.fn();
  const opening = openPdf(large, onFailure, controller.signal);
  const assertion = expect(opening).rejects.toMatchObject({ name: "AbortError" });
  await vi.waitFor(() => expect(getDocument).toHaveBeenCalledOnce());
  rangeTransport().requestDataRange(256, 512);
  const rangeSignal = read.mock.calls[1][1]?.signal;
  controller.abort();
  await assertion;
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(rangeSignal?.aborted).toBe(true);
  expect(task.destroy).toHaveBeenCalledOnce();
  expect(onFailure).not.toHaveBeenCalled();
});

it.each(["caller", "transport"])("aborts an in-flight range through the %s after PDF loading", async (cancel) => {
  read.mockResolvedValueOnce(new Response(new Uint8Array(32))).mockImplementation(stalledFetch);
  const { pdf, task } = loadingTask(true);
  const controller = new AbortController();
  const onFailure = vi.fn();
  const add = vi.spyOn(controller.signal, "addEventListener");
  const remove = vi.spyOn(controller.signal, "removeEventListener");
  expect(await openPdf(large, onFailure, controller.signal)).toBe(pdf);
  expect(remove).toHaveBeenCalledWith("abort", add.mock.calls[0][1]);

  const transport = rangeTransport();
  transport.requestDataRange(256, 512);
  const rangeSignal = read.mock.calls[1][1]?.signal;
  expect(rangeSignal?.aborted).toBe(false);
  if (cancel === "caller") controller.abort();
  else transport.abort();
  expect(rangeSignal?.aborted).toBe(true);
  transport.requestDataRange(512, 768);
  expect(read).toHaveBeenCalledTimes(2);
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(onFailure).not.toHaveBeenCalled();
  expect(task.destroy).not.toHaveBeenCalled();
});

it("still rejects on a failed range for readers without a cancellation signal", async () => {
  read.mockResolvedValueOnce(new Response(new Uint8Array(32))).mockResolvedValueOnce(new Response(null, { status: 503 }));
  const { task } = loadingTask();
  const onFailure = vi.fn();
  const opening = openPdf(large, onFailure);
  const assertion = expect(opening).rejects.toThrow("Range request failed (503)");
  await vi.waitFor(() => expect(getDocument).toHaveBeenCalledOnce());
  rangeTransport().requestDataRange(256, 512);
  await assertion;
  expect(onFailure).toHaveBeenCalledOnce();
  expect(task.destroy).toHaveBeenCalledOnce();
});
