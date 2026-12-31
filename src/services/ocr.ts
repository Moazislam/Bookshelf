/**
 * OCR for scanned books: PDFs whose pages are only images, and comics (CBZ).
 * Recognition is PaddleOCR only (native, in the Rust backend). It needs the
 * model packs for the selected languages, which download once and then work
 * offline. Where PaddleOCR cannot run (Intel Macs, iOS, a failed ONNX Runtime
 * load, a plain web build) OCR is unavailable and the entry points are hidden.
 * The recognised text goes into the normal full-text index, one chunk per page,
 * so library search and "find in document" work like for any other PDF.
 *
 * Progress is saved after every batch of pages, so a job interrupted by
 * quitting the app (or Android killing it in the background) resumes where it
 * stopped on the next launch.
 */
import { useEffect } from "react";
import { toast } from "sonner";
import { create } from "zustand";
import { api, logEvent, errorMessage, isTauri, type OcrModelPack, type OcrPage, type OcrStatus } from "@/services/api";
import { DEFAULT_LANGUAGE, isOcrLanguage, languageName, paddlePacksFor, removeLegacyOcrCache } from "@/services/ocrLanguages";
import { useLibrary } from "@/stores/library";
import { useSettings } from "@/stores/settings";
import { useUI } from "@/stores/ui";
import type { Document, TextChunk } from "@/types";

/** True when a book was indexed but has no text at all, so OCR can help. */
export const needsOcr = (doc: Document) =>
  (doc.format === "pdf" || doc.format === "cbz") && doc.textIndexed && doc.textSource === "none" && !doc.remoteOnly && !doc.missing;

const PROGRESS_KEY = "ocr.progress";
const BATCH = 5;

export interface OcrJob {
  id: string;
  contentHash: string;
  title: string;
  langs: string[];
  status: "queued" | "running";
  /** Pages finished so far (including ones done before a resume). */
  done: number;
  total: number;
  /** Pages that produced text. */
  found: number;
  /** For the time estimate: when this run started and at which page. */
  startedAt: number;
  startedPage: number;
}

interface SavedProgress {
  contentHash: string;
  next: number;
  found: number;
  langs: string[];
  pageTotal?: number;
}

interface OcrState {
  jobs: Record<string, OcrJob>;
  modelStatus: OcrStatus | null;
  /** True once the backend has been asked, so "unknown" and "unavailable" differ. */
  statusChecked: boolean;
  modelDownload: { received: number; total: number } | null;
  /** Book whose OCR screen is open. */
  dialogId: string | null;
  openDialog: (id: string) => void;
  closeDialog: () => void;
}

export const useOcr = create<OcrState>((set) => ({
  jobs: {},
  modelStatus: null,
  statusChecked: false,
  modelDownload: null,
  dialogId: null,
  openDialog: (id) => set({ dialogId: id }),
  closeDialog: () => set({ dialogId: null }),
}));

const patchJob = (id: string, patch: Partial<OcrJob> | null) =>
  useOcr.setState((s) => {
    const jobs = { ...s.jobs };
    if (patch === null) delete jobs[id];
    else jobs[id] = { ...jobs[id], ...patch };
    return { jobs };
  });

export const isOcrRunning = () => Object.keys(useOcr.getState().jobs).length > 0;

const queue: string[] = [];
const starting = new Set<string>();
const cancelled = new Set<string>();
let running = false;

const taskId = (id: string) => `ocr-${id}`;

/** The saved language choice, limited to languages PaddleOCR covers. */
export const defaultOcrLanguages = () => {
  const v = useSettings.getState().values["ocr.languages"];
  const langs = Array.isArray(v) ? v.filter(isOcrLanguage) : [];
  return langs.length ? langs : [DEFAULT_LANGUAGE];
};

const UNAVAILABLE = "Text recognition isn't available on this device.";

/** A short reason OCR can't run here, or null when it can (or the status isn't known yet). */
export function ocrUnavailableReason(status: OcrStatus | null, checked = true): string | null {
  if (status?.supported) return null;
  if (!status) return checked ? UNAVAILABLE : null;
  return (status as OcrStatus & { reason?: string }).reason || UNAVAILABLE;
}

/** Model packs the languages need that aren't installed yet. */
export function missingOcrPacks(langs: string[], status: OcrStatus | null): OcrModelPack[] {
  const needed = paddlePacksFor(langs) ?? [];
  return status?.packs.filter((pack) => needed.includes(pack.id) && !pack.installed) ?? [];
}

/** True when every model pack the languages need is installed. */
export const ocrPacksInstalled = (langs: string[], status: OcrStatus | null) =>
  !!status?.supported && !!paddlePacksFor(langs)?.every((id) => status.installedPacks.includes(id));

/**
 * The saved choice limited to languages whose model packs are installed. Empty
 * when OCR can't run here or no pack is installed, so automatic OCR after
 * import just does nothing.
 */
export async function installedOcrLanguages() {
  const status = await refreshOcrModelStatus();
  if (!status?.supported) return [];
  const installed = (langs: string[]) => langs.filter((code) => ocrPacksInstalled([code], status));
  const ready = installed(defaultOcrLanguages());
  return ready.length ? ready : installed([DEFAULT_LANGUAGE]);
}

let unsupportedLogged = false;

export async function refreshOcrModelStatus() {
  if (!isTauri()) {
    useOcr.setState({ modelStatus: null, statusChecked: true });
    return null;
  }
  try {
    const status = await api.ocrStatus();
    const reason = ocrUnavailableReason(status);
    if (reason && !unsupportedLogged) {
      unsupportedLogged = true;
      console.warn("OCR unavailable:", reason);
    }
    useOcr.setState({ modelStatus: status, statusChecked: true });
    return status;
  } catch (e) {
    console.warn("Could not check OCR models", e);
    useOcr.setState({ modelStatus: null, statusChecked: true });
    return null;
  }
}

/**
 * Whether OCR can run on this device. Entry points (menus, buttons) hide or
 * disable themselves when `available` is false; `reason` explains why. While the
 * status is still being read, `available` is false and `reason` is null.
 */
export function useOcrAvailability() {
  const status = useOcr((s) => s.modelStatus);
  const checked = useOcr((s) => s.statusChecked);
  useEffect(() => {
    if (!checked) void refreshOcrModelStatus();
  }, [checked]);
  return { available: !!status?.supported, reason: checked ? ocrUnavailableReason(status) : null };
}

/** Non-hook form for event handlers; reflects the last status read. */
export const ocrAvailable = () => !!useOcr.getState().modelStatus?.supported;

export async function downloadOcrModels(packs: OcrModelPack[]) {
  if (!packs.length || useOcr.getState().modelDownload) return;
  const total = packs.reduce((size, pack) => size + pack.sizeBytes, 0);
  const progress = (received: number) => useOcr.setState({ modelDownload: { received, total } });
  progress(0);
  let completed = 0;
  let current: OcrModelPack | null = null;
  let unlisten: (() => void) | undefined;
  try {
    unlisten = await api.onOcrModelProgress(({ pack, received }) => {
      if (current?.id === pack) progress(completed + Math.min(received, current.sizeBytes));
    });
    for (const pack of packs) {
      current = pack;
      await api.ocrDownloadModels(pack.id);
      current = null;
      completed += pack.sizeBytes;
      progress(completed);
    }
  } finally {
    current = null;
    unlisten?.();
    await refreshOcrModelStatus();
    useOcr.setState({ modelDownload: null });
  }
}

export async function savedOcrProgress(doc: Pick<Document, "id" | "contentHash">): Promise<SavedProgress | null> {
  try {
    const raw = await api.cacheGet(doc.id, PROGRESS_KEY);
    const p = raw ? (JSON.parse(raw) as SavedProgress) : null;
    return p?.contentHash === doc.contentHash &&
      Number.isInteger(p.next) &&
      p.next >= 1 &&
      Number.isInteger(p.found) &&
      p.found >= 0 &&
      p.found < p.next &&
      Array.isArray(p.langs) &&
      p.langs.every((lang) => typeof lang === "string") &&
      (p.next === 1 || (p.pageTotal !== undefined && Number.isInteger(p.pageTotal) && p.next <= p.pageTotal))
      ? p
      : null;
  } catch {
    return null;
  }
}
const saveProgress = (doc: Pick<Document, "id" | "contentHash">, p: Omit<SavedProgress, "contentHash"> | null) =>
  api.cacheSet(doc.id, PROGRESS_KEY, p ? JSON.stringify({ ...p, contentHash: doc.contentHash }) : "", doc.contentHash);

/**
 * Queue a book for OCR. `resume` continues from saved progress (same languages);
 * otherwise the book's text index is rebuilt from page 1.
 */
export async function startOcr(doc: Document, langs: string[], resume = false) {
  if (useOcr.getState().jobs[doc.id] || starting.has(doc.id)) return;
  starting.add(doc.id);
  let saved: SavedProgress | null;
  let languages: string[];
  try {
    saved = resume ? await savedOcrProgress(doc) : null;
    if (resume && !saved) return;
    languages = saved?.langs.length ? saved.langs : langs.length ? langs : [DEFAULT_LANGUAGE];
    if (!saved) await saveProgress(doc, { next: 1, found: 0, langs: languages });
  } finally {
    starting.delete(doc.id);
  }
  cancelled.delete(doc.id);
  patchJob(doc.id, {
    id: doc.id,
    contentHash: doc.contentHash,
    title: doc.title,
    langs: languages,
    status: "queued",
    done: saved ? saved.next - 1 : 0,
    total: saved?.pageTotal ?? doc.pageCount ?? 0,
    found: saved?.found ?? 0,
    startedAt: Date.now(),
    startedPage: saved ? saved.next - 1 : 0,
  });
  useUI
    .getState()
    .upsertTask({ id: taskId(doc.id), label: "Recognising text", detail: `${doc.title} — waiting`, progress: 0, status: "running" });
  queue.push(doc.id);
  void run();
}

/** Stop a job. Text recognised so far stays searchable; the next run starts over. */
export function cancelOcr(id: string) {
  cancelled.add(id);
  const i = queue.indexOf(id);
  if (i >= 0) {
    queue.splice(i, 1);
    const job = useOcr.getState().jobs[id];
    if (job) {
      void saveProgress(job, null)
        .catch((e) => {
          toast.error("Could not clear text recognition progress", { description: errorMessage(e) });
        })
        .finally(() => finish(id));
    }
  }
}

function finish(id: string) {
  patchJob(id, null);
  useUI.getState().removeTask(taskId(id));
}

/** Offer OCR right after an import finds a PDF with no text layer. */
export function offerOcr(doc: Document) {
  toast(`“${doc.title}” has no searchable text`, {
    description: "It looks like a scanned book. Recognise the text so you can search it?",
    duration: 12000,
    action: { label: "Recognise text", onClick: () => useOcr.getState().openDialog(doc.id) },
  });
}

/** Called on startup: continue jobs that a previous shutdown interrupted. */
export async function resumeInterruptedOcr(docs: Document[]) {
  void removeLegacyOcrCache();
  // Without PaddleOCR and its packs a saved job can't continue. Keep its progress and stay quiet.
  const status = await refreshOcrModelStatus();
  if (!status?.supported) return;
  // A re-run on a book that already had OCR text is resumed too; its saved progress marks it.
  const resumable = (doc: Document) =>
    needsOcr(doc) || ((doc.format === "pdf" || doc.format === "cbz") && doc.textSource === "ocr" && !doc.remoteOnly && !doc.missing);
  for (const doc of docs.filter(resumable)) {
    const saved = await savedOcrProgress(doc);
    if (!saved || !ocrPacksInstalled(saved.langs, status)) continue;
    await startOcr(doc, saved.langs, true);
    toast(`Continuing text recognition for “${doc.title}”`, {
      description: `Picking up at page ${saved.next}.`,
      action: { label: "Show", onClick: () => useOcr.getState().openDialog(doc.id) },
    });
  }
}

// Keep the screen (and so the app) awake while OCR runs; Android pauses apps in
// the background. Not every WebView supports this, so failures are ignored.
let wakeLock: { release: () => Promise<void> } | null = null;
let wakeWanted = false;
async function holdWakeLock(on: boolean) {
  wakeWanted = on;
  try {
    if (on && !wakeLock && "wakeLock" in navigator) {
      const lock = await (
        navigator as Navigator & { wakeLock: { request: (t: "screen") => Promise<{ release: () => Promise<void> }> } }
      ).wakeLock.request("screen");
      // OCR may have finished, or another request won, while this one was pending.
      if (!wakeWanted || wakeLock) await lock.release();
      else wakeLock = lock;
    } else if (!on && wakeLock) {
      await wakeLock.release();
      wakeLock = null;
    }
  } catch {
    wakeLock = null;
  }
}
// A wake lock is dropped whenever the page is hidden; take it again on return.
if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && running) {
      wakeLock = null;
      void holdWakeLock(true);
    }
  });
}

async function run() {
  if (running) return;
  running = true;
  void holdWakeLock(true);
  const ui = useUI.getState();
  try {
    while (queue.length) {
      const id = queue.shift()!;
      const doc = await api.getDocument(id).catch(() => null);
      const job = useOcr.getState().jobs[id];
      if (!doc || !job || doc.contentHash !== job.contentHash) {
        finish(id);
        continue;
      }
      patchJob(id, { status: "running", startedAt: Date.now() });
      try {
        const found = await recognise(doc, job);
        if (found === null) {
          await saveProgress(doc, null);
          finish(id);
          toast(`Stopped recognising “${doc.title}”`);
          continue;
        }
        const fresh = await api.getDocument(id);
        const current = useLibrary.getState().byId[id];
        if (fresh.contentHash !== doc.contentHash || (current && current.contentHash !== doc.contentHash)) {
          finish(id);
          continue;
        }
        useLibrary.getState().upsertDocuments([fresh]);
        patchJob(id, null);
        ui.upsertTask({
          id: taskId(id),
          label: found ? "Text recognised" : "No text found",
          detail: doc.title,
          progress: 1,
          status: "done",
        });
        if (found)
          toast.success(`“${doc.title}” is now searchable`, { description: `Text found on ${found} page${found === 1 ? "" : "s"}.` });
        else toast.warning(`No text found in “${doc.title}”`, { description: "Check that the right languages were picked." });
        const completed = useUI.getState().tasks[taskId(id)];
        setTimeout(() => {
          const currentUI = useUI.getState();
          if (currentUI.tasks[taskId(id)] === completed) currentUI.removeTask(taskId(id));
        }, 4000);
      } catch (e) {
        console.warn("OCR failed", doc.fileName, e);
        patchJob(id, null);
        logEvent(`OCR ${doc.fileName} (${doc.fileSize} bytes) ${errorMessage(e)}`);
        ui.upsertTask({
          id: taskId(id),
          retry: () => useOcr.getState().openDialog(id),
          label: `Could not recognise text in ${doc.title}`,
          detail: errorMessage(e),
          progress: null,
          status: "error",
        });
      }
    }
  } finally {
    running = false;
    void holdWakeLock(false);
  }
}

type PageInput = { kind: "pdf"; canvas: HTMLCanvasElement } | { kind: "cbz"; page: number };

async function recognisePage(id: string, input: PageInput, langs: string[]): Promise<OcrPage> {
  if (input.kind === "cbz") return api.ocrRecogniseCbz(id, input.page - 1, langs);
  const blob = await new Promise<Blob>((resolve, reject) => {
    input.canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not encode the OCR page"))), "image/png");
  });
  return api.ocrRecogniseImage(new Uint8Array(await blob.arrayBuffer()), langs);
}

type PageSource = { total: number; image: (n: number) => Promise<PageInput>; close: () => Promise<void> };

async function openPages(doc: Document): Promise<PageSource> {
  if (doc.format === "cbz") {
    return {
      total: await api.ocrCbzPageCount(doc.id, doc.contentHash),
      image: async (n) => ({ kind: "cbz", page: n }),
      close: async () => {},
    };
  }
  const { openPdf } = await import("@/services/pdf");
  // pdf.js may keep a page promise pending after the transport fails.
  // Only one OCR page is rendered at a time. Release its handler after each page.
  let rangeError: Error | undefined;
  let interrupt: ((e: Error) => void) | undefined;
  const pdf = await openPdf(doc, (reason) => {
    rangeError = reason instanceof Error ? reason : new Error(String(reason));
    interrupt?.(rangeError);
  });
  const render = async (n: number): Promise<PageInput> => {
    const page = await pdf.getPage(n);
    try {
      // ~2000 px wide is plenty for book text and keeps memory low on phones.
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: Math.min(3, Math.max(1.5, 2000 / base.width)) });
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(viewport.width);
      canvas.height = Math.round(viewport.height);
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) throw new Error("Canvas is not available");
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      // "print" renders without requestAnimationFrame, which never fires while the
      // window is minimised or the Android app is in the background.
      await page.render({ canvas, canvasContext: ctx, viewport, intent: "print" }).promise;
      return { kind: "pdf", canvas };
    } finally {
      page.cleanup();
    }
  };
  return {
    total: pdf.numPages,
    image: async (n) => {
      if (rangeError) throw rangeError;
      const interrupted = new Promise<never>((_, reject) => {
        interrupt = reject;
      });
      try {
        return await Promise.race([render(n), interrupted]);
      } finally {
        interrupt = undefined;
      }
    },
    close: () => pdf.loadingTask.destroy(),
  };
}

/**
 * Recognises the remaining pages and indexes the text. Returns how many pages
 * had text, or null when the job was cancelled.
 */
async function recognise(doc: Document, job: OcrJob): Promise<number | null> {
  const pages = await openPages(doc);
  const ui = useUI.getState();
  try {
    const status = await refreshOcrModelStatus();
    const unavailable = ocrUnavailableReason(status);
    if (unavailable) throw new Error(unavailable);
    if (!ocrPacksInstalled(job.langs, status)) {
      throw new Error(`Download the text recognition models for ${job.langs.map(languageName).join(", ")} first (open Recognise text).`);
    }
    let done = job.done;
    let found = job.found;
    if (done > 0 && job.total !== pages.total) {
      await saveProgress(doc, { next: 1, found: 0, langs: job.langs });
      done = 0;
      found = 0;
    }
    patchJob(doc.id, { total: pages.total, done, found, startedPage: done });
    let batch: TextChunk[] = [];
    for (let n = done + 1; n <= pages.total; n++) {
      if (cancelled.has(doc.id)) return null;
      ui.upsertTask({
        id: taskId(doc.id),
        label: "Recognising text",
        detail: `${doc.title} — page ${n} of ${pages.total}`,
        progress: (n - 1) / pages.total,
        status: "running",
      });
      const image = await pages.image(n);
      let page: OcrPage | null;
      try {
        page = await recognisePage(doc.id, image, job.langs).catch((e) => {
          if (cancelled.has(doc.id)) return null;
          throw e;
        });
      } finally {
        if (image.kind === "pdf") image.canvas.width = image.canvas.height = 0;
      }
      if (!page || cancelled.has(doc.id)) return null;
      const text = cleanText(page.text);
      const lines =
        text && doc.format === "pdf"
          ? page.lines.map((line) => ({ ...line, text: cleanText(line.text) })).filter((line) => line.text)
          : undefined;
      // Every page is sent, even an empty one: the backend replaces text page by page,
      // so a re-run that stops part way keeps the old text of the pages it has not reached.
      batch.push({ locator: String(n), label: `Page ${n}`, text, lines: lines?.length ? lines : undefined });
      if (text) found++;
      const last = n === pages.total;
      if (last || n % BATCH === 0) {
        await api.indexDocumentText(doc.id, doc.contentHash, batch, false, last, {
          pageTotal: pages.total,
          next: n + 1,
          found,
          langs: job.langs,
        });
        batch = [];
      }
      patchJob(doc.id, { done: n, found });
    }
    if (pages.total === 0) {
      if (cancelled.has(doc.id)) return null;
      await api.indexDocumentText(doc.id, doc.contentHash, [], true, true, {
        pageTotal: 0,
        next: 1,
        found: 0,
        langs: job.langs,
      });
    }
    return found;
  } finally {
    await pages.close();
  }
}

/**
 * Tidies OCR output: trims lines and drops ones that are only border noise
 * (no letter or digit at all). Lines that are just a number, such as page
 * numbers, are kept so they can be searched.
 */
export function cleanText(text: string) {
  return text
    .split("\n")
    .map((l) => l.trimEnd())
    .filter((l) => !l || /[\p{L}\p{N}]/u.test(l))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
