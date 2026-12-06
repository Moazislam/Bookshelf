import { expect, it, vi } from "vitest";
import { api } from "./api";
import { savedOcrProgress, startOcr, useOcr } from "./ocr";
import type { Document } from "@/types";

vi.mock("./pdf", () => ({ openPdf: vi.fn() }));
vi.mock("./api", async (importOriginal) => {
  const real = await importOriginal<typeof import("./api")>();
  return { ...real, isTauri: () => true, api: {
    ...real.api,
    cacheGet: vi.fn(),
    cacheSet: vi.fn(),
    getDocument: vi.fn(),
    ocrStatus: vi.fn(),
    ocrCbzPageCount: vi.fn(),
    ocrRecogniseCbz: vi.fn(),
    indexDocumentText: vi.fn(),
  } };
});

const doc = { id: "comic", contentHash: "hash", format: "cbz", title: "Comic", pageCount: 10 } as Document;
const initial = { contentHash: doc.contentHash, next: 1, found: 0, langs: ["eng"] };

it("accepts a page-one OCR checkpoint only for the current document hash", async () => {
  vi.mocked(api.cacheGet).mockResolvedValueOnce(JSON.stringify(initial))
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

  await startOcr(doc, ["eng"], false, "auto");
  await vi.waitFor(() => {
    expect(api.indexDocumentText).toHaveBeenCalledTimes(1);
    expect(useOcr.getState().jobs[doc.id]).toBeUndefined();
  });

  expect(api.cacheSet).toHaveBeenCalledExactlyOnceWith(doc.id, "ocr.progress", JSON.stringify({
    next: 1, found: 0, langs: ["eng"], contentHash: doc.contentHash,
  }), doc.contentHash);
  expect(vi.mocked(api.cacheSet).mock.invocationCallOrder[0]).toBeLessThan(
    vi.mocked(api.ocrRecogniseCbz).mock.invocationCallOrder[0],
  );
  expect(api.ocrCbzPageCount).toHaveBeenCalledWith(doc.id, doc.contentHash);
  expect(api.ocrRecogniseCbz).toHaveBeenCalledExactlyOnceWith(doc.id, 0, ["eng"]);
  expect(api.indexDocumentText).toHaveBeenCalledWith(doc.id, doc.contentHash, [
    { locator: "1", label: "Page 1", text: "Visible text", lines: undefined },
  ], false, true, { pageTotal: 1, next: 2, found: 1, langs: ["eng"] });
});
