import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { toast } from "sonner";
import { reportAction } from "@/features/feedback/report";
import { api, errorMessage } from "@/services/api";
import { isAndroidApp, listenAndroidIntents, takePendingAndroidIntents } from "@/services/androidSystem";
import { enqueuePdfProcessing } from "@/services/pdfProcessing";
import { refreshLibrary } from "@/stores/library";
import { useUI } from "@/stores/ui";
import type { ImportProgress, ImportReport } from "@/types";

export const SUPPORTED_EXTENSIONS = ["pdf", "epub", "txt", "text", "md", "markdown", "cbz", "docx", "pptx"];
export const SUPPORTED_FORMATS_TEXT = "PDF, EPUB, CBZ, Word (.docx), PowerPoint (.pptx), plain text and Markdown.";

let listenersReady: Promise<void> | undefined;
const jobLabels = new Map<string, number>();
type OpenDocument = (id: string) => void;
const incomingJobs = new Map<string, OpenDocument>();
const completedWhileStarting = new Map<string, { report: ImportReport; ready: Promise<void> }>();
let startingIncomingJobs = 0;

function openImportedDocument(report: ImportReport, openDocument: OpenDocument) {
  const id = report.imported[0] ?? report.relinked[0] ?? report.duplicates[0]?.existingId;
  if (id) openDocument(id);
}

/** Subscribe once to backend import events. */
export function initImportListeners() {
  return listenersReady ??= registerImportListeners();
}

async function registerImportListeners() {
  await listen<ImportProgress>("import-progress", ({ payload }) => {
    useUI.getState().upsertTask({
      id: payload.jobId,
      label: `Importing ${payload.index + 1} of ${payload.total}`,
      detail: payload.fileName,
      progress: payload.total ? payload.index / payload.total : null,
      status: "running",
    });
  });
  await listen<ImportReport>("import-complete", async ({ payload }) => {
    const ui = useUI.getState();
    jobLabels.delete(payload.jobId);
    const openDocument = incomingJobs.get(payload.jobId);
    incomingJobs.delete(payload.jobId);
    const ready = refreshLibrary().catch((e) => console.warn("Could not refresh the library after import", e));
    // A duplicate can finish before the command returning its job ID does.
    const mayBeOpening = Boolean(openDocument) || startingIncomingJobs > 0;
    if (!openDocument && startingIncomingJobs) completedWhileStarting.set(payload.jobId, { report: payload, ready });
    await ready;
    if (openDocument) openImportedDocument(payload, openDocument);
    if (payload.pdfPending.length) enqueuePdfProcessing(payload.pdfPending);

    const added = payload.imported.length;
    const parts = [] as string[];
    if (added) parts.push(`${added} added`);
    if (payload.relinked.length) parts.push(`${payload.relinked.length} relinked`);
    if (payload.duplicates.length) parts.push(`${payload.duplicates.length} already in library`);
    if (payload.errors.length) parts.push(`${payload.errors.length} failed`);
    if (payload.warnings.length) parts.push(`${payload.warnings.length} warning${payload.warnings.length > 1 ? "s" : ""}`);
    ui.upsertTask({ id: payload.jobId, label: "Import finished", detail: parts.join(" · "), progress: 1, status: payload.errors.length ? "error" : "done" });
    setTimeout(() => useUI.getState().removeTask(payload.jobId), 4000);

    if (payload.errors.length) {
      toast.error(`${payload.errors.length} file${payload.errors.length > 1 ? "s" : ""} could not be imported`, {
        description: payload.errors.slice(0, 4).map((e) => `${e.fileName}: ${e.message}`).join("\n"),
        duration: 10000,
        action: reportAction("Some files could not be imported", payload.errors[0]?.message),
      });
    }
    if (payload.warnings.length) {
      toast.warning(
        `${payload.warnings.length} file${payload.warnings.length > 1 ? "s" : ""} imported with warnings`,
        { description: payload.warnings.slice(0, 4).map((w) => `${w.fileName}: ${w.message}`).join("\n"), duration: 10000 },
      );
    }
    if (added || payload.relinked.length) {
      toast.success(added === 1 ? "Document added to your library" : `${added + payload.relinked.length} documents imported`, {
        description: parts.join(" · "),
      });
    } else if (payload.duplicates.length && !payload.errors.length && !mayBeOpening) {
      // "Open with" on a book already in the library just opens it: no message needed.
      toast.message("Nothing new to import", { description: "Those files are already in your library." });
    }
  });
}

export async function importPaths(paths: string[], collectionId?: string | null, openDocument?: OpenDocument) {
  if (!paths.length) return;
  if (openDocument) startingIncomingJobs++;
  try {
    const job = await api.importPaths(paths, collectionId);
    if (job.total === 0) {
      toast.message("No supported files found", { description: `BookShelf can import ${SUPPORTED_FORMATS_TEXT}` });
      return;
    }
    if (openDocument) {
      const completed = completedWhileStarting.get(job.jobId);
      if (completed) {
        await completed.ready;
        openImportedDocument(completed.report, openDocument);
        return;
      }
      incomingJobs.set(job.jobId, openDocument);
    }
    jobLabels.set(job.jobId, job.total);
    useUI.getState().upsertTask({ id: job.jobId, label: `Importing ${job.total} file${job.total > 1 ? "s" : ""}`, progress: 0, status: "running" });
  } catch (e) {
    toast.error("Import failed", { description: errorMessage(e), action: reportAction("Import failed", e) });
  } finally {
    if (openDocument && --startingIncomingJobs === 0) completedWhileStarting.clear();
  }
}

let incomingListenersReady: Promise<void> | undefined;

export function initAndroidImportListeners(openDocument: OpenDocument) {
  if (!isAndroidApp()) return;
  incomingListenersReady ??= (async () => {
    await initImportListeners();
    let draining = Promise.resolve();
    const drain = () => {
      draining = draining.then(async () => {
        for (const paths of await takePendingAndroidIntents()) {
          await importPaths(paths, null, paths.length === 1 ? openDocument : undefined);
        }
      }).catch((e) => {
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

export async function pickAndImportFiles(collectionId?: string | null) {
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
  });
  if (!selected) return;
  await importPaths(Array.isArray(selected) ? selected : [selected], collectionId);
}

export async function pickAndImportFolder(collectionId?: string | null) {
  const selected = await open({ directory: true, multiple: true, title: "Import a folder" });
  if (!selected) return;
  await importPaths(Array.isArray(selected) ? selected : [selected], collectionId);
}
