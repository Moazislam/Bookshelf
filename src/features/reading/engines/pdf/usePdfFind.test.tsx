// @vitest-environment jsdom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { api } from "@/services/api";
import type { PDFDocumentProxy } from "@/services/pdf";
import type { Document } from "@/types";
import { usePdfFind } from "./usePdfFind";
import { usePdfTextSources } from "./usePdfTextSources";

vi.mock("@/services/api", () => ({
  api: { getOcrLines: vi.fn(), hasOcrLines: vi.fn(), getIndexedPdfText: vi.fn() },
}));
vi.mock("@/services/ocr", () => ({ useOcr: () => false }));

it("opens a library result when ready and navigates among native, OCR, and boxless matches", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const pdf = {
    numPages: 3,
    getPage: async (page: number) => ({
      getTextContent: async () => ({ items: [{ str: page === 1 ? "native match" : "", hasEOL: false }] }),
    }),
  } as unknown as PDFDocumentProxy;
  const doc = { id: "scanned-pdf", textSource: "none", textIndexed: true } as Document;
  let page = 1;
  const currentPage = () => page;
  const navigate = vi.fn((target: number, _recordHistory: boolean) => {
    page = target;
  });
  // A stopped OCR run leaves indexed text and some boxes before setting textSource.
  vi.mocked(api.hasOcrLines).mockResolvedValue(true);
  vi.mocked(api.getOcrLines).mockImplementation(async (_id, page) =>
    page === 2 ? [{ text: "OCR match", x: 0.1, y: 0.1, w: 0.3, h: 0.1, conf: 1 }] : [],
  );
  vi.mocked(api.getIndexedPdfText).mockResolvedValue([["3", "Legacy match"]]);
  const target = { key: "library-result", query: "match", locator: "3" };
  let find!: ReturnType<typeof usePdfFind>;

  function FindHarness({ enabled }: { enabled: boolean }) {
    const { readOcrLines, readIndexedText } = usePdfTextSources(pdf, doc);
    find = usePdfFind(pdf, currentPage, navigate, { enabled, readOcrLines, readIndexedText, target });
    return null;
  }

  try {
    act(() => root.render(<FindHarness enabled={false} />));
    expect(find.isOpen).toBe(false);
    expect(navigate).not.toHaveBeenCalled();

    act(() => root.render(<FindHarness enabled />));
    expect(find.isOpen).toBe(true);
    expect(find.request.query).toBe("match");
    expect(navigate).toHaveBeenLastCalledWith(3, false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(find.total).toBe(3);
    expect(find.index).toBe(3);
    expect(find.activeMatch).toMatchObject({ page: 3, unpositioned: true });
    expect(api.hasOcrLines).toHaveBeenCalledExactlyOnceWith(doc.id);
    expect(vi.mocked(api.getOcrLines).mock.calls).toEqual([
      [doc.id, 3],
      [doc.id, 2],
    ]);
    expect(api.getIndexedPdfText).toHaveBeenCalledExactlyOnceWith(doc.id);

    act(() => find.step(1));
    expect(navigate).toHaveBeenLastCalledWith(1, true);
    act(() => find.step(-1));
    expect(navigate).toHaveBeenLastCalledWith(3, true);
    expect(find.activeMatch).toMatchObject({ page: 3, unpositioned: true });

    act(() => find.close());
    act(() => root.render(<FindHarness enabled />));
    expect(find.isOpen).toBe(false);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
