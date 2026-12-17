import { expect, it, vi } from "vitest";
import { openPdf, type PDFDocumentProxy } from "./pdf";
import { useUI } from "@/stores/ui";
import { api } from "./api";
import { savedOcrProgress, startOcr, useOcr } from "./ocr";
import type { Document } from "@/types";

vi.mock("./pdf", () => ({ openPdf: vi.fn() }));
vi.mock("./api", async (importOriginal) => {
  const real = await importOriginal<typeof import("./api")>();
  return {
    ...real,
    isTauri: () => true,
    api: {
      ...real.api,
      cacheGet: vi.fn(),
      cacheSet: vi.fn(),
      getDocument: vi.fn(),
      ocrStatus: vi.fn(),
      ocrCbzPageCount: vi.fn(),
      ocrRecogniseCbz: vi.fn(),
      indexDocumentText: vi.fn(),
    },
  };
});

const doc = { id: "comic", contentHash: "hash", format: "cbz", title: "Comic", pageCount: 10 } as Document;
const initial = { contentHash: doc.contentHash, next: 1, found: 0, langs: ["eng"] };

it("accepts a page-one OCR checkpoint only for the current document hash", async () => {
  vi.mocked(api.cacheGet)
    .mockResolvedValueOnce(JSON.stringify(initial))
    .mockResolvedValueOnce(JSON.stringify({ ...initial, contentHash: "previous" }))
    .mockResolvedValueOnce(JSON.stringify({ next: 6, found: 4, langs: ["eng"] }));
  expect(await savedOcrProgress(doc)).toEqual(initial);
  expect(await savedOcrProgress(doc)).toBeNull();
  expect(await savedOcrProgress(doc)).toBeNull();
});

it("persists page one before recognition and indexes the actual archive length", async () => {
  vi.mocked(api.cacheSet).mockResolvedValue(undefined);
  vi.mocked(api.getDocument).mockResolvedValue(doc);
  vi.mocked(api.ocrCbzPageCount).mockResolvedValue(1);
  vi.mocked(api.ocrStatus).mockResolvedValue({ supported: true, installedPacks: ["core", "latin"], packs: [] });
  vi.mocked(api.ocrRecogniseCbz).mockResolvedValue({ text: "Visible text", lines: [] });
  vi.mocked(api.indexDocumentText).mockResolvedValue(undefined);

  await startOcr(doc, ["eng"]);
  await vi.waitFor(() => {
    expect(api.indexDocumentText).toHaveBeenCalledTimes(1);
    expect(useOcr.getState().jobs[doc.id]).toBeUndefined();
  });

  expect(api.cacheSet).toHaveBeenCalledExactlyOnceWith(
    doc.id,
    "ocr.progress",
    JSON.stringify({
      next: 1,
      found: 0,
      langs: ["eng"],
      contentHash: doc.contentHash,
    }),
    doc.contentHash,
  );
  expect(vi.mocked(api.cacheSet).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(api.ocrRecogniseCbz).mock.invocationCallOrder[0]);
  expect(api.ocrCbzPageCount).toHaveBeenCalledWith(doc.id, doc.contentHash);
  expect(api.ocrRecogniseCbz).toHaveBeenCalledExactlyOnceWith(doc.id, 0, ["eng"]);
  expect(api.indexDocumentText).toHaveBeenCalledWith(
    doc.id,
    doc.contentHash,
    [{ locator: "1", label: "Page 1", text: "Visible text", lines: undefined }],
    false,
    true,
    { pageTotal: 1, next: 2, found: 1, langs: ["eng"] },
  );
});

it("releases a stuck OCR page after a failed range and offers recovery", async () => {
  const pdf = { ...doc, id: "failed-range", format: "pdf" } as Document;
  vi.mocked(api.getDocument).mockResolvedValueOnce(pdf);
  vi.mocked(api.ocrStatus).mockResolvedValueOnce({ supported: true, installedPacks: ["core", "latin"], packs: [] });
  const destroy = vi.fn().mockResolvedValue(undefined);
  vi.mocked(openPdf).mockImplementationOnce(
    async (_, fail) =>
      ({
        numPages: 3,
        getPage: () => {
          fail?.(new Error("Range unavailable"));
          return new Promise(() => {});
        },
        loadingTask: { destroy },
      }) as unknown as PDFDocumentProxy,
  );
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    await startOcr(pdf, ["eng"]);
    await vi.waitFor(() =>
      expect(useUI.getState().tasks["ocr-failed-range"]).toMatchObject({
        status: "error",
        detail: "Range unavailable",
        retry: expect.any(Function),
      }),
    );
    expect(destroy).toHaveBeenCalledOnce();
    expect(useOcr.getState().jobs[pdf.id]).toBeUndefined();
  } finally {
    warn.mockRestore();
  }
});

it("reports a native OCR failure instead of falling back to another engine", async () => {
  const failing = { ...doc, id: "paddle-fails" } as Document;
  vi.mocked(api.getDocument).mockResolvedValueOnce(failing);
  vi.mocked(api.ocrStatus).mockResolvedValueOnce({ supported: true, installedPacks: ["core"], packs: [] });
  vi.mocked(api.ocrCbzPageCount).mockResolvedValueOnce(2);
  vi.mocked(api.ocrRecogniseCbz).mockRejectedValueOnce(new Error("ONNX session failed"));
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    await startOcr(failing, ["eng"]);
    await vi.waitFor(() =>
      expect(useUI.getState().tasks["ocr-paddle-fails"]).toMatchObject({ status: "error", detail: "ONNX session failed" }),
    );
    expect(api.ocrRecogniseCbz).toHaveBeenCalledOnce();
  } finally {
    warn.mockRestore();
  }
});

it.each([
  { scenario: "OCR is unsupported on this device", status: { supported: false, installedPacks: [], packs: [] }, detail: /isn't available/ },
  {
    scenario: "the model packs are not installed",
    status: { supported: true, installedPacks: ["core"], packs: [] },
    detail: /Download the text recognition models/,
    langs: ["fra"],
  },
])("fails the job with a reason when $scenario", async ({ status, detail, langs }) => {
  const id = `blocked-${detail.source.length}`;
  const blocked = { ...doc, id } as Document;
  vi.mocked(api.getDocument).mockResolvedValueOnce(blocked);
  vi.mocked(api.ocrStatus).mockResolvedValueOnce(status);
  vi.mocked(api.ocrCbzPageCount).mockResolvedValueOnce(1);
  vi.mocked(api.ocrRecogniseCbz).mockClear();
  await startOcr(blocked, langs ?? ["eng"]);
  await vi.waitFor(() =>
    expect(useUI.getState().tasks[`ocr-${id}`]).toMatchObject({ status: "error", detail: expect.stringMatching(detail) }),
  );
  expect(api.ocrRecogniseCbz).not.toHaveBeenCalled();
});
