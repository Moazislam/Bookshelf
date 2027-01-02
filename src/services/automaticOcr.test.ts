import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useSettings } from "@/stores/settings";
import { useUI } from "@/stores/ui";
import type { Document } from "@/types";
import { api } from "./api";
import { startOcr } from "./ocr";
import { openPdf, pageText, type PDFDocumentProxy } from "./pdf";
import { enqueuePdfProcessing } from "./pdfProcessing";

vi.mock("./api", async (importOriginal) => {
  const real = await importOriginal<typeof import("./api")>();
  return {
    ...real,
    isTauri: () => true,
    api: { ...real.api, getDocument: vi.fn(), indexDocumentText: vi.fn(), ocrStatus: vi.fn() },
    logEvent: vi.fn(),
  };
});
vi.mock("./ocr", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./ocr")>()),
  startOcr: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("./pdf", () => ({ openPdf: vi.fn(), pageText: vi.fn(), parsePdfDate: vi.fn() }));
vi.mock("@/stores/library", () => ({ useLibrary: { getState: () => ({ byId: {}, upsertDocuments: vi.fn() }) } }));

const scan = {
  id: "scan",
  title: "Scanned book",
  fileName: "scan.pdf",
  format: "pdf",
  contentHash: "scan-hash",
  metadataReady: true,
  textIndexed: false,
  missing: false,
  remoteOnly: false,
} as Document;
const indexed: Document = { ...scan, textIndexed: true, textSource: "none" };
const initialSettings = useSettings.getState().values;

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  useSettings.setState({ values: initialSettings });
  useUI.setState({ tasks: {} });
});

const packs = (...installed: string[]) => ({
  supported: true,
  installedPacks: installed,
  packs: [],
});

it.each([
  { scenario: "the selected pack was removed", selected: ["deu"], status: packs("core"), expected: ["eng"] },
  { scenario: "some selected packs are still installed", selected: ["deu", "fra", "eng"], status: packs("core"), expected: ["eng"] },
  { scenario: "every selected pack is installed", selected: ["deu", "fra"], status: packs("core", "latin"), expected: ["deu", "fra"] },
  { scenario: "there are no saved languages", selected: [], status: packs("core"), expected: ["eng"] },
  { scenario: "an unknown language code is saved", selected: ["xxx"], status: packs("core"), expected: ["eng"] },
  { scenario: "no pack is installed", selected: ["eng"], status: packs(), expected: null },
  {
    scenario: "OCR is unsupported on this device",
    selected: ["eng"],
    status: { supported: false, installedPacks: [], packs: [] },
    expected: null,
  },
])("automatic OCR after import with $scenario", async ({ selected, status, expected }) => {
  useSettings.setState({ values: { ...initialSettings, "library.extractText": true, "ocr.languages": selected } });
  vi.mocked(api.ocrStatus).mockResolvedValue(status);
  vi.mocked(api.getDocument).mockResolvedValueOnce(scan).mockResolvedValueOnce(indexed);
  vi.mocked(api.indexDocumentText).mockResolvedValue(undefined);
  vi.mocked(openPdf).mockResolvedValue({
    numPages: 1,
    getPage: async () => ({ cleanup: vi.fn() }),
    loadingTask: { destroy: vi.fn().mockResolvedValue(undefined) },
  } as unknown as PDFDocumentProxy);
  vi.mocked(pageText).mockResolvedValue("");

  enqueuePdfProcessing([scan.id]);
  await vi.waitFor(() => expect(useUI.getState().tasks["pdf-processing"]?.status).toBe("done"));

  expect(useUI.getState().tasks[`pdf-error-${scan.id}`]).toBeUndefined();
  expect(api.indexDocumentText).toHaveBeenCalledExactlyOnceWith(scan.id, scan.contentHash, [], true, true);
  if (expected) expect(startOcr).toHaveBeenCalledExactlyOnceWith(indexed, expected);
  else expect(startOcr).not.toHaveBeenCalled();
});
