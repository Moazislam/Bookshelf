import { delMany, keys } from "idb-keyval";
import { beforeEach, expect, it, vi } from "vitest";
import { useSettings } from "@/stores/settings";
import { defaultOcrLanguages, missingOcrPacks, ocrPacksInstalled, ocrUnavailableReason } from "./ocr";
import { removeLegacyOcrCache } from "./ocrLanguages";

vi.mock("./pdf", () => ({ openPdf: vi.fn() }));
vi.mock("idb-keyval", () => ({ keys: vi.fn(), delMany: vi.fn() }));

const choose = (langs: string[]) => useSettings.setState((s) => ({ values: { ...s.values, "ocr.languages": langs } }));
const pack = (id: string, installed: boolean) => ({ id, sizeBytes: 1, installed });

it("keeps only languages PaddleOCR covers in the saved choice", () => {
  choose(["fra", "xxx", "chi_sim"]);
  expect(defaultOcrLanguages()).toEqual(["fra", "chi_sim"]);
  choose(["xxx"]);
  expect(defaultOcrLanguages()).toEqual(["eng"]);
  choose([]);
  expect(defaultOcrLanguages()).toEqual(["eng"]);
});

it("explains why OCR is unavailable and stays quiet while the status is unknown", () => {
  expect(ocrUnavailableReason({ supported: true, installedPacks: [], packs: [] })).toBeNull();
  expect(ocrUnavailableReason(null, false)).toBeNull();
  expect(ocrUnavailableReason(null)).toMatch(/isn't available/);
  expect(ocrUnavailableReason({ supported: false, installedPacks: [], packs: [] })).toMatch(/isn't available/);
  const reason = { supported: false, installedPacks: [], packs: [], reason: "Needs AVX2" };
  expect(ocrUnavailableReason(reason)).toBe("Needs AVX2");
});

it("lists the packs a language choice still needs", () => {
  const status = { supported: true, installedPacks: ["core"], packs: [pack("core", true), pack("latin", false), pack("arabic", false)] };
  expect(missingOcrPacks(["eng"], status)).toEqual([]);
  expect(missingOcrPacks(["eng", "fra", "deu"], status).map((p) => p.id)).toEqual(["latin"]);
  expect(ocrPacksInstalled(["eng"], status)).toBe(true);
  expect(ocrPacksInstalled(["fra"], status)).toBe(false);
  expect(ocrPacksInstalled(["eng"], { ...status, supported: false })).toBe(false);
});

beforeEach(() => {
  vi.resetAllMocks();
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => stored.set(k, v) });
});

it("removes only the old language-model cache, once", async () => {
  vi.mocked(keys).mockResolvedValue(["bookshelf-ocr/fra.traineddata", "other-key", "bookshelf-ocr/eng.traineddata"]);
  await removeLegacyOcrCache();
  expect(delMany).toHaveBeenCalledExactlyOnceWith(["bookshelf-ocr/fra.traineddata", "bookshelf-ocr/eng.traineddata"]);
  await removeLegacyOcrCache();
  expect(keys).toHaveBeenCalledOnce();
});
