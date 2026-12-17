import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { toast } from "sonner";
import { reportAction } from "@/features/feedback/report";
import { api, errorMessage, isMobile } from "@/services/api";
import { isAndroidApp, listenAndroidIntents, takePendingAndroidIntents } from "@/services/androidSystem";
import { enqueuePdfProcessing } from "@/services/pdfProcessing";
import { refreshLibrary } from "@/stores/library";
import { useUI } from "@/stores/ui";
import type { ImportProgress, ImportReport } from "@/types";

export const SUPPORTED_EXTENSIONS = ["pdf", "epub", "txt", "text", "md", "markdown", "cbz", "docx", "pptx"];
export const SUPPORTED_FORMATS_TEXT = "PDF, EPUB, CBZ, Word (.docx), PowerPoint (.pptx), plain text and Markdown.";

let listenersReady: Promise<void> | undefined;
type OpenDocument = (id: string) => void;
interface ImportOptions {
  collectionId?: string | null;
  copy?: boolean;
}
interface ImportJobOptions extends ImportOptions {
  openDocument?: OpenDocument;
  resolved?: () => void;
  replaceFailure?: () => void;
}
interface RetrySource {
  fileName: string;
  replace: () => void;
  reset: () => void;
}
const activeJobs = new Map<string, ImportJobOptions>();
const completedWhileStarting = new Map<
  string,
  { report: ImportReport; ready: Promise<void>; setOptions: (options: ImportOptions) => void }
>();
let startingJobs = 0;
let startingIncomingJobs = 0;

function openImportedDocument(report: ImportReport, openDocument: OpenDocument) {
  const id = report.imported[0] ?? report.relinked[0] ?? report.duplicates[0]?.existingId;
  if (id) openDocument(id);
}

/** Subscribe once to backend import events. */
export function initImportListeners() {
  return (listenersReady ??= registerImportListeners().catch((error) => {
    listenersReady = undefined;
    throw error;
  }));
}

async function registerImportListeners() {
  const stopProgress = await listen<ImportProgress>("import-progress", ({ payload }) => {
    useUI.getState().upsertTask({
      id: payload.jobId,
      kind: "import",
      label: `Importing ${payload.index + 1} of ${payload.total}`,
      detail: payload.fileName,
      progress: payload.total > 1 ? payload.index / payload.total : null,
      status: "running",
    });
  });
  await listen<ImportReport>("import-complete", async ({ payload }) => {
    const options = activeJobs.get(payload.jobId);
    activeJobs.delete(payload.jobId);
    const openDocument = options?.openDocument;
    const ready = refreshLibrary().catch(() => {
      toast.error("Could not refresh your library", {
        description: "Refresh to check the import before adding these files again.",
        action: { label: "Refresh", onClick: () => void refreshLibrary().catch((e) => toast.error(errorMessage(e))) },
      });
    });
    // A job can finish before the command returns its ID and associates its options.
    // Show the report immediately and wait for those options only if someone retries it early.
    const mayBeOpening = Boolean(openDocument) || startingIncomingJobs > 0;
    let retryOptions = Promise.resolve<ImportOptions>(options ?? {});
    if (!options && startingJobs) {
      retryOptions = new Promise((setOptions) => {
        completedWhileStarting.set(payload.jobId, { report: payload, ready, setOptions });
      });
    }
    await ready;
    if (openDocument) openImportedDocument(payload, openDocument);
    if (payload.pdfPending.length) enqueuePdfProcessing(payload.pdfPending);

    const added = payload.imported.length;
    const parts = [] as string[];
    parts.push(`${added} added`);
    if (payload.relinked.length) parts.push(`${payload.relinked.length} relinked`);
    parts.push(`${payload.duplicates.length} duplicates`);
    parts.push(`${payload.errors.length} failed`);
    if (payload.warnings.length) parts.push(`${payload.warnings.length} warning${payload.warnings.length > 1 ? "s" : ""}`);
    options?.replaceFailure?.();
    showImportReport(payload, parts.join(" · "), retryOptions);
    if (!payload.errors.length) options?.resolved?.();
    if (payload.warnings.length) {
      toast.warning(`${payload.warnings.length} file${payload.warnings.length > 1 ? "s" : ""} imported with warnings`, {
        description: payload.warnings
          .slice(0, 4)
          .map((w) => `${w.fileName}: ${w.message}`)
          .join("\n"),
        duration: 10000,
      });
    }
    if (added || payload.relinked.length) {
      toast.success(added === 1 ? "Document added to your library" : `${added + payload.relinked.length} documents imported`, {
        description: "See Activity for the full report.",
      });
    } else if (payload.duplicates.length && !payload.errors.length && !mayBeOpening) {
      // "Open with" on a book already in the library just opens it: no message needed.
      toast.message("Nothing new to import", { description: "Those files are already in your library." });
    }
    if (payload.errors.length) {
      toast.error(`${payload.errors.length} ${payload.errors.length === 1 ? "file" : "files"} failed to import`, {
        description: `${payload.errors[0].fileName} — ${payload.errors[0].message}. Open Activity to retry.`,
        className: "!text-danger",
        duration: Infinity,
        closeButton: true,
        id: payload.jobId,
      });
    }
  }).catch((error) => {
    stopProgress();
    throw error;
  });
}

function removeImportFailure(jobId: string, retry: () => void) {
  const ui = useUI.getState();
  const task = ui.tasks[jobId];
  if (!task?.failures) return;
  const remaining = task.failures.filter((row) => row.retry !== retry);
  if (remaining.length === task.failures.length) return;
  if (remaining.length) ui.upsertTask({ ...task, failures: remaining, label: `${remaining.length} unresolved` });
  else {
    toast.dismiss(jobId);
    ui.removeTask(jobId);
  }
}

function showImportReport(report: Pick<ImportReport, "jobId" | "errors">, detail: string, options: Promise<ImportOptions>) {
  const failures = report.errors.map((issue) => {
    let retrying = false;
    const retry = () => {
      const task = useUI.getState().tasks[report.jobId];
      if (retrying || !task?.failures?.some((row) => row.retry === retry)) return;
      retrying = true;
      void options.then(({ collectionId, copy }) =>
        startImport(
          [issue.path],
          { collectionId, copy },
          {
            fileName: issue.fileName,
            replace: () => removeImportFailure(report.jobId, retry),
            reset: () => {
              retrying = false;
            },
          },
        ),
      );
    };
    return { fileName: issue.fileName, message: issue.message, path: issue.path, retry };
  });
  useUI.getState().upsertTask({
    id: report.jobId,
    kind: "import",
    label: "Import finished",
    detail,
    failures,
    progress: 1,
    status: failures.length ? "error" : "done",
  });
}

export function importPaths(
  paths: string[],
  collectionId?: string | null,
  openDocument?: OpenDocument,
  resolved?: () => void,
  copy?: boolean,
) {
  return startImport(paths, { collectionId, openDocument, resolved, copy });
}

async function startImport(paths: string[], options: ImportJobOptions, retry?: RetrySource) {
  if (!paths.length) return;
  const { collectionId, copy, openDocument, resolved } = options;
  startingJobs++;
  if (openDocument) startingIncomingJobs++;
  try {
    await initImportListeners();
    const job = await api.importPaths(paths, collectionId, copy);
    if (job.total === 0) {
      retry?.reset();
      toast.message("No supported files found", { description: `BookShelf can import ${SUPPORTED_FORMATS_TEXT}` });
      return;
    }
    const completed = completedWhileStarting.get(job.jobId);
    if (completed) {
      completedWhileStarting.delete(job.jobId);
      retry?.replace();
      completed.setOptions(options);
      await completed.ready;
      if (!completed.report.errors.length) resolved?.();
      if (openDocument) openImportedDocument(completed.report, openDocument);
      return;
    }
    activeJobs.set(job.jobId, { ...options, replaceFailure: retry?.replace });
    // A native progress event may already contain a filename. Keep that richer state.
    const ui = useUI.getState();
    if (!ui.tasks[job.jobId]) {
      ui.upsertTask({
        id: job.jobId,
        kind: "import",
        label: `Importing ${job.total} file${job.total > 1 ? "s" : ""}`,
        progress: null,
        status: "running",
      });
    }
  } catch (e) {
    const jobId = crypto.randomUUID();
    const message = errorMessage(e);
    const errors = paths.map((path) => ({
      path,
      fileName: retry?.fileName || path.split(/[\\/]/).pop() || path,
      message,
      existingId: null,
    }));
    retry?.replace();
    showImportReport({ jobId, errors }, "Import could not start", Promise.resolve(options));
    toast.error("Import failed", {
      id: jobId,
      duration: Infinity,
      closeButton: true,
      description: message,
      action: reportAction("Import failed", e),
    });
  } finally {
    if (openDocument) startingIncomingJobs--;
    if (--startingJobs === 0) {
      for (const completed of completedWhileStarting.values()) completed.setOptions({});
      completedWhileStarting.clear();
    }
  }
}

let incomingListenersReady: Promise<void> | undefined;

export function initAndroidImportListeners(openDocument: OpenDocument) {
  if (!isAndroidApp()) return;
  incomingListenersReady ??= (async () => {
    await initImportListeners();
    let draining = Promise.resolve();
    const drain = () => {
      draining = draining
        .then(async () => {
          for (const paths of await takePendingAndroidIntents()) {
            await importPaths(paths, null, paths.length === 1 ? openDocument : undefined);
          }
        })
        .catch((e) => {
          toast.error("Could not open files from Android", { description: errorMessage(e) });
        });
    };
    await listenAndroidIntents(drain);
    drain();
  })().catch((e) => {
    incomingListenersReady = undefined;
    console.warn("Could not listen for incoming Android files", e);
  });
}

function pickerFailed(error: unknown) {
  toast.error("Could not open the file picker", { description: errorMessage(error) });
  return null;
}

export async function pickAndImportFiles(collectionId?: string | null) {
  if (typeof window !== "undefined" && !isMobile() && window.innerWidth >= 768) {
    const { offerDesktopImport } = await import("./ImportTarget");
    offerDesktopImport([], collectionId);
    return;
  }
  const selected = await open({
    multiple: true,
    directory: false,
    title: "Import documents",
    filters: [
      { name: "Documents", extensions: SUPPORTED_EXTENSIONS },
      { name: "PDF", extensions: ["pdf"] },
      { name: "EPUB", extensions: ["epub"] },
      { name: "Comics", extensions: ["cbz"] },
      { name: "Office", extensions: ["docx", "pptx"] },
      { name: "Text", extensions: ["txt", "text", "md", "markdown"] },
    ],
  }).catch(pickerFailed);
  if (!selected) return;
  await importPaths(Array.isArray(selected) ? selected : [selected], collectionId);
}
