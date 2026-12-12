import { beforeEach, expect, it, vi } from "vitest";
import { open } from "@tauri-apps/plugin-dialog";
import { api } from "@/services/api";
import { useUI } from "@/stores/ui";
import type { ImportProgress, ImportReport } from "@/types";
import { importPaths, pickAndImportFiles } from "./importer";

const callbacks = vi.hoisted(() => new Map<string, (event: { payload: ImportProgress | ImportReport }) => Promise<void>>());
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (event, callback) => { callbacks.set(event, callback); }),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("@/services/api", () => ({ api: { importPaths: vi.fn() }, errorMessage: String }));
vi.mock("@/services/pdfProcessing", () => ({ enqueuePdfProcessing: vi.fn() }));
vi.mock("@/stores/library", () => ({ refreshLibrary: async () => {} }));
vi.mock("@/features/feedback/report", () => ({ reportAction: vi.fn() }));
vi.mock("@/services/androidSystem", () => ({}));

beforeEach(() => {
  vi.clearAllMocks();
  useUI.setState({ tasks: {} });
});

it("keeps the native filename when progress arrives before the job ID", async () => {
  vi.mocked(api.importPaths).mockImplementationOnce(async () => {
    await callbacks.get("import-progress")!({ payload: { jobId: "one", index: 0, total: 1, fileName: "كتاب.pdf" } });
    return { jobId: "one", total: 1 };
  });
  await importPaths(["content://picker/1"]);
  expect(useUI.getState().tasks.one).toMatchObject({ kind: "import", detail: "كتاب.pdf", progress: null, status: "running" });
});

it("does not resurrect a finished import when the job ID arrives late", async () => {
  vi.mocked(api.importPaths).mockImplementationOnce(async () => {
    await callbacks.get("import-complete")!({ payload: {
      jobId: "two", imported: ["id"], relinked: [], errors: [], warnings: [], duplicates: [], pdfPending: [],
    } });
    return { jobId: "two", total: 1 };
  });
  await importPaths(["notes.txt"]);
  expect(useUI.getState().tasks.two.status).toBe("done");
});

it("leaves the library idle on cancel", async () => {
  vi.mocked(open).mockResolvedValueOnce(null);
  await pickAndImportFiles();
  expect(api.importPaths).not.toHaveBeenCalled();
  expect(useUI.getState().tasks).toEqual({});
});
