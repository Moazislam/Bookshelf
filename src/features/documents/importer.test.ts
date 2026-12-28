import { beforeEach, expect, it, vi } from "vitest";
import { open } from "@tauri-apps/plugin-dialog";
import { toast } from "sonner";
import { api } from "@/services/api";
import { useUI } from "@/stores/ui";
import type { ImportIssue, ImportProgress, ImportReport } from "@/types";
import { importPaths, pickAndImportFiles } from "./importer";

vi.mock("sonner", () => ({ toast: { dismiss: vi.fn(), success: vi.fn(), error: vi.fn(), message: vi.fn(), warning: vi.fn() } }));
const callbacks = vi.hoisted(() => new Map<string, (event: { payload: ImportProgress | ImportReport }) => Promise<void>>());
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (event, callback) => {
    callbacks.set(event, callback);
  }),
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

function reportFailures(jobId: string, errors: ImportIssue[]) {
  return callbacks.get("import-complete")!({
    payload: { jobId, imported: [], relinked: [], warnings: [], pdfPending: [], errors, duplicates: [] },
  });
}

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
    await callbacks.get("import-complete")!({
      payload: {
        jobId: "two",
        imported: ["id"],
        relinked: [],
        errors: [],
        warnings: [],
        duplicates: [],
        pdfPending: [],
      },
    });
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

it("retains the entire mixed report and retries the original path", async () => {
  vi.useFakeTimers();
  try {
    vi.mocked(api.importPaths).mockResolvedValueOnce({ jobId: "batch", total: 40 });
    await importPaths(["folder"], "collection");
    const issue = { path: "folder/broken.pdf", fileName: "broken.pdf", message: "Invalid PDF", existingId: null };
    await callbacks.get("import-complete")!({
      payload: {
        jobId: "batch",
        imported: Array(35).fill("id"),
        relinked: [],
        warnings: [],
        pdfPending: [],
        errors: [issue, { ...issue, fileName: "second.pdf" }],
        duplicates: Array(3).fill(issue),
      },
    });
    vi.advanceTimersByTime(31000);
    const task = useUI.getState().tasks.batch;
    expect(task.detail).toBe("35 added · 3 duplicates · 2 failed");
    expect(task.failures).toHaveLength(2);
    vi.mocked(api.importPaths).mockResolvedValueOnce({ jobId: "retry", total: 1 });
    task.failures![0].retry();
    task.failures![0].retry();
    await vi.advanceTimersByTimeAsync(1);
    expect(api.importPaths).toHaveBeenCalledTimes(2);
    expect(api.importPaths).toHaveBeenLastCalledWith([issue.path], "collection", undefined);
    await callbacks.get("import-complete")!({
      payload: {
        jobId: "retry",
        imported: ["new"],
        relinked: [],
        warnings: [],
        pdfPending: [],
        errors: [],
        duplicates: [],
      },
    });
    expect(useUI.getState().tasks.batch.failures?.map((f) => f.fileName)).toEqual(["second.pdf"]);
  } finally {
    vi.useRealTimers();
  }
});

it("clears a failed submission after retry and preserves the copy option", async () => {
  vi.mocked(api.importPaths).mockRejectedValueOnce(new Error("unavailable"));
  await importPaths(["one.txt"], "shelf", undefined, undefined, true);
  const failed = Object.values(useUI.getState().tasks)[0];
  expect(failed.failures?.[0].message).toContain("unavailable");
  vi.mocked(api.importPaths).mockResolvedValueOnce({ jobId: "retry-submit", total: 1 });
  failed.failures![0].retry();
  await vi.waitFor(() => expect(useUI.getState().tasks["retry-submit"]).toBeDefined());
  expect(api.importPaths).toHaveBeenLastCalledWith(["one.txt"], "shelf", true);
  await callbacks.get("import-complete")!({
    payload: { jobId: "retry-submit", imported: ["id"], relinked: [], warnings: [], pdfPending: [], errors: [], duplicates: [] },
  });
  expect(useUI.getState().tasks[failed.id]).toBeUndefined();
});

it("keeps only the latest failure after a failed retry and a rejected start", async () => {
  const issue = { path: "content://picker/1", fileName: "كتاب.pdf", message: "Unreadable file", existingId: null };
  vi.mocked(api.importPaths).mockResolvedValueOnce({ jobId: "first-attempt", total: 2 });
  await importPaths([issue.path, "another/كتاب.pdf"], "shelf", undefined, undefined, false);
  const otherIssue = { ...issue, path: "another/كتاب.pdf" };
  await reportFailures("first-attempt", [issue, otherIssue]);

  vi.mocked(api.importPaths).mockResolvedValueOnce({ jobId: "second-attempt", total: 1 });
  useUI.getState().tasks["first-attempt"].failures![0].retry();
  await vi.waitFor(() => expect(useUI.getState().tasks["second-attempt"]?.status).toBe("running"));
  await reportFailures("second-attempt", [{ ...issue, message: "File access expired" }]);
  expect(useUI.getState().tasks["first-attempt"].failures).toMatchObject([{ path: otherIssue.path, message: otherIssue.message }]);
  expect(useUI.getState().tasks["second-attempt"].failures?.[0].message).toBe("File access expired");

  vi.mocked(api.importPaths).mockRejectedValueOnce(new Error("Picker unavailable"));
  useUI.getState().tasks["second-attempt"].failures![0].retry();
  await vi.waitFor(() => expect(useUI.getState().tasks["second-attempt"]).toBeUndefined());
  expect(api.importPaths).toHaveBeenLastCalledWith([issue.path], "shelf", false);
  const failures = Object.values(useUI.getState().tasks).flatMap((task) => task.failures ?? []);
  expect(failures).toMatchObject([
    { path: otherIssue.path, message: otherIssue.message },
    { path: issue.path, fileName: issue.fileName, message: "Error: Picker unavailable" },
  ]);
});

it("keeps early reports visible and retries once with the original options when the job ID arrives", async () => {
  const issue = { path: "early.pdf", fileName: "early.pdf", message: "Unreadable file", existingId: null };
  let returnJob!: () => void;
  const returnJobWhenReady = new Promise<void>((resolve) => {
    returnJob = resolve;
  });
  vi.mocked(api.importPaths).mockImplementationOnce(async () => {
    await reportFailures("early-failure", [issue]);
    await returnJobWhenReady;
    return { jobId: "early-failure", total: 1 };
  });
  vi.mocked(api.importPaths).mockResolvedValueOnce({ jobId: "early-retry", total: 1 });
  const starting = importPaths([issue.path], "shelf", undefined, undefined, false);
  try {
    await vi.waitFor(() => expect(useUI.getState().tasks["early-failure"]?.status).toBe("error"));
    const retry = useUI.getState().tasks["early-failure"].failures![0].retry;
    retry();
    retry();
    await reportFailures("unrelated", [{ ...issue, path: "unrelated.pdf", fileName: "unrelated.pdf" }]);
    expect(useUI.getState().tasks.unrelated.status).toBe("error");
    expect(api.importPaths).toHaveBeenCalledTimes(1);
  } finally {
    returnJob();
    await starting;
  }
  await vi.waitFor(() => expect(useUI.getState().tasks["early-retry"]?.status).toBe("running"));
  expect(api.importPaths).toHaveBeenCalledTimes(2);
  expect(api.importPaths).toHaveBeenLastCalledWith([issue.path], "shelf", false);
  await reportFailures("early-retry", [issue]);
  expect(useUI.getState().tasks["early-failure"]).toBeUndefined();
});

it("keeps the failure retryable if the file is no longer available", async () => {
  const issue = { path: "gone.pdf", fileName: "gone.pdf", message: "Unreadable file", existingId: null };
  vi.mocked(api.importPaths).mockResolvedValueOnce({ jobId: "missing-file", total: 1 });
  await importPaths([issue.path]);
  await reportFailures("missing-file", [issue]);

  vi.mocked(api.importPaths).mockResolvedValueOnce({ jobId: "no-files", total: 0 });
  const retry = useUI.getState().tasks["missing-file"].failures![0].retry;
  retry();
  await vi.waitFor(() => expect(toast.message).toHaveBeenCalledWith("No supported files found", expect.anything()));
  expect(useUI.getState().tasks["missing-file"].failures?.[0].retry).toBe(retry);

  vi.mocked(api.importPaths).mockResolvedValueOnce({ jobId: "file-found", total: 1 });
  retry();
  await vi.waitFor(() => expect(useUI.getState().tasks["file-found"]?.status).toBe("running"));
  await reportFailures("file-found", []);
  expect(useUI.getState().tasks["missing-file"]).toBeUndefined();
});
