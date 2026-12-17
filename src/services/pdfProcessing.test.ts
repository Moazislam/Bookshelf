import { expect, it, vi } from "vitest";
import { enqueuePdfProcessing } from "./pdfProcessing";
import { useUI } from "@/stores/ui";
import { logEvent } from "./api";
import { openPdf } from "./pdf";

vi.mock("./api", () => ({ api: {}, logEvent: vi.fn(), errorMessage: String }));
vi.mock("./pdf", () => ({ openPdf: vi.fn(), pageText: vi.fn(), parsePdfDate: vi.fn() }));
vi.mock("./ocr", () => ({}));
vi.mock("@/stores/settings", () => ({ useSettings: { getState: () => ({ values: { "library.extractText": true } }) } }));
vi.mock("@/stores/library", () => ({
  useLibrary: {
    getState: () => ({ byId: { a: { id: "a", fileName: "scan.pdf", fileSize: 220200960, metadataReady: true, contentHash: "same" } } }),
  },
}));

it("keeps retries visible when the previous PDF task expires", async () => {
  vi.useFakeTimers();
  try {
    vi.mocked(openPdf)
      .mockRejectedValueOnce(new Error("failed read"))
      .mockImplementationOnce(async (_, fail) => {
        await new Promise((resolve) => setTimeout(resolve, 4000));
        fail?.(new Error("lost range"));
        return new Promise<never>(() => {});
      });
    const tasks = () => useUI.getState().tasks;
    enqueuePdfProcessing(["a"]);
    await vi.waitFor(() => expect(tasks()["pdf-error-a"]?.status).toBe("error"));
    expect(logEvent).toHaveBeenCalledWith(expect.stringContaining("scan.pdf (220200960 bytes)"));
    tasks()["pdf-error-a"].retry!();
    await vi.waitFor(() => expect(openPdf).toHaveBeenCalledTimes(2));
    await vi.advanceTimersByTimeAsync(2600);
    expect(tasks()["pdf-processing"].status).toBe("running");
    await vi.advanceTimersByTimeAsync(1500);
    expect(tasks()["pdf-error-a"].detail).toContain("lost range");
  } finally {
    vi.useRealTimers();
  }
});
