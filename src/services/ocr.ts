/**
 * OCR for scanned books: PDFs whose pages are only images, and comics (CBZ).
 * Desktop and Android recognition use PaddleOCR when the selected language
 * packs are installed. Tesseract runs in a web worker as the fallback (and on
 * iOS). Both engines work offline once their models are installed.
 * The recognised text goes into the normal full-text index, one chunk per page,
 * so library search and "find in document" work like for any other PDF.
 *
 * Progress is saved after every batch of pages, so a job interrupted by
 * quitting the app (or Android killing it in the background) resumes where it
 * stopped on the next launch.
 */
import { toast } from "sonner";
import { create } from "zustand";
import type { Worker as OcrWorker } from "tesseract.js";
import { api, errorMessage, fileUrl, isTauri, type OcrModelPack, type OcrPage, type OcrStatus } from "@/services/api";
import { BUILT_IN, CACHE_PATH, isInstalled, languageName, paddlePacksFor } from "@/services/ocrLanguages";
import { useLibrary } from "@/stores/library";
import { useSettings, type Settings } from "@/stores/settings";
import { useUI } from "@/stores/ui";
import type { Document, TextChunk } from "@/types";

/** True when a book was indexed but has no text at all, so OCR can help. */
export const needsOcr = (doc: Document) =>
  (doc.format === "pdf" || doc.format === "cbz") && doc.textIndexed && doc.textSource === "none" && !doc.missing;

const PROGRESS_KEY = "ocr.progress";
const BATCH = 5;

type OcrEngine = "paddle" | "tesseract";

export interface OcrJob {
  id: string;
  contentHash: string;
  title: string;
  langs: string[];
  status: "queued" | "running";
  engine: OcrEngine | null;
  enginePreference: Settings["ocr.engine"];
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
  modelDownload: { received: number; total: number } | null;
  /** Book whose OCR screen is open. */
  dialogId: string | null;
  openDialog: (id: string) => void;
  closeDialog: () => void;
}

export const useOcr = create<OcrState>((set) => ({
  jobs: {},
  modelStatus: null,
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
let worker: OcrWorker | null = null;
let workerLangs = "";

const taskId = (id: string) => `ocr-${id}`;

export const defaultOcrLanguages = () => {
  const v = useSettings.getState().values["ocr.languages"];
  return Array.isArray(v) && v.length ? v : [BUILT_IN];
};

let unsupportedLogged = false;

export async function refreshOcrModelStatus() {
  if (!isTauri()) return null;
  try {
    const status = await api.ocrStatus();
    // Builds without PaddleOCR (or a phone where ONNX Runtime would not load) explain why.
    // Tesseract takes over silently, so the reason only goes to the log, once.
    const reason = (status as OcrStatus & { reason?: string }).reason;
    if (!status.supported && reason && !unsupportedLogged) {
      unsupportedLogged = true;
      console.warn("Enhanced OCR unavailable; using Tesseract:", reason);
    }
    useOcr.setState({ modelStatus: status });
    return status;
  } catch (e) {
    console.warn("Could not check OCR models", e);
    useOcr.setState({ modelStatus: null });
    return null;
  }
}

export function ocrEngineFor(langs: string[], preference: Settings["ocr.engine"], status: OcrStatus | null): OcrEngine {
  if (preference === "tesseract" || !status?.supported) return "tesseract";
  const packs = paddlePacksFor(langs);
  return packs?.every((id) => status.installedPacks.includes(id)) ? "paddle" : "tesseract";
}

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
    return p?.contentHash === doc.contentHash && Number.isInteger(p.next) && p.next >= 1
      && Number.isInteger(p.found) && p.found >= 0 && p.found < p.next
      && Array.isArray(p.langs) && p.langs.every((lang) => typeof lang === "string")
      && (p.next === 1 || (p.pageTotal !== undefined && Number.isInteger(p.pageTotal) && p.next <= p.pageTotal))
      ? p : null;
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
export async function startOcr(
  doc: Document,
  langs: string[],
  resume = false,
  enginePreference = useSettings.getState().values["ocr.engine"],
) {
  if (useOcr.getState().jobs[doc.id] || starting.has(doc.id)) return;
  starting.add(doc.id);
  let saved: SavedProgress | null;
  let languages: string[];
  try {
    saved = resume ? await savedOcrProgress(doc) : null;
    if (resume && !saved) return;
    languages = saved?.langs.length ? saved.langs : langs.length ? langs : [BUILT_IN];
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
    engine: null,
    enginePreference,
    done: saved ? saved.next - 1 : 0,
    total: saved?.pageTotal ?? doc.pageCount ?? 0,
    found: saved?.found ?? 0,
    startedAt: Date.now(),
    startedPage: saved ? saved.next - 1 : 0,
  });
  useUI.getState().upsertTask({ id: taskId(doc.id), label: "Recognising text", detail: `${doc.title} — waiting`, progress: 0, status: "running" });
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
      void saveProgress(job, null).catch((e) => {
        toast.error("Could not clear text recognition progress", { description: errorMessage(e) });
      }).finally(() => finish(id));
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
  // A re-run on a book that already had OCR text is resumed too; its saved progress marks it.
  const resumable = (doc: Document) => needsOcr(doc) || ((doc.format === "pdf" || doc.format === "cbz") && doc.textSource === "ocr" && !doc.missing);
  for (const doc of docs.filter(resumable)) {
    const saved = await savedOcrProgress(doc);
    if (!saved) continue;
    await startOcr(doc, saved.langs, true);
    toast(`Continuing text recognition for “${doc.title}”`, {
      description: `Picking up at page ${saved.next}.`,
      action: { label: "Show", onClick: () => useOcr.getState().openDialog(doc.id) },
    });
  }
}

async function getWorker(langs: string[]) {
  const key = langs.join("+");
  if (worker && workerLangs === key) return worker;
  await worker?.terminate().catch(() => {});
  worker = null;
  for (const l of langs) {
    if (!(await isInstalled(l))) throw new Error(`The ${languageName(l)} language pack is not downloaded. Get it in Settings → Library.`);
  }
  // tesseract.js is CommonJS; depending on the bundler the API sits on the module or on `default`.
  const mod = await import("tesseract.js");
  const { createWorker, OEM } = "createWorker" in mod ? mod : (mod as unknown as { default: typeof mod }).default;
  const w = await createWorker(langs, OEM.LSTM_ONLY, {
    workerPath: "/tesseract/worker.min.js",
    corePath: "/tesseract/core",
    langPath: "/tesseract/lang",
    workerBlobURL: false,
    // English is read from the app bundle, downloaded languages from IndexedDB
    // (ocrLanguages.ts). Nothing is fetched from the network here.
    cachePath: CACHE_PATH,
    cacheMethod: "readOnly",
  });
  // Chinese is written without spaces; keep tesseract from inserting them between characters.
  if (langs.includes("chi_sim")) await w.setParameters({ preserve_interword_spaces: "1" });
  worker = w;
  workerLangs = key;
  return w;
}

// Keep the screen (and so the app) awake while OCR runs; Android pauses apps in
// the background. Not every WebView supports this, so failures are ignored.
let wakeLock: { release: () => Promise<void> } | null = null;
async function holdWakeLock(on: boolean) {
  try {
    if (on && !wakeLock && "wakeLock" in navigator) {
      wakeLock = await (navigator as Navigator & { wakeLock: { request: (t: "screen") => Promise<{ release: () => Promise<void> }> } }).wakeLock.request("screen");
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
        ui.upsertTask({ id: taskId(id), label: found ? "Text recognised" : "No text found", detail: doc.title, progress: 1, status: "done" });
        if (found) toast.success(`“${doc.title}” is now searchable`, { description: `Text found on ${found} page${found === 1 ? "" : "s"}.` });
        else toast.warning(`No text found in “${doc.title}”`, { description: "Check that the right languages were picked." });
        setTimeout(() => useUI.getState().removeTask(taskId(id)), 4000);
      } catch (e) {
        console.warn("OCR failed", doc.fileName, e);
        patchJob(id, null);
        ui.upsertTask({ id: taskId(id), label: `Could not recognise text in ${doc.title}`, detail: errorMessage(e), progress: null, status: "error" });
      }
    }
  } finally {
    running = false;
    void holdWakeLock(false);
    // Free the engine's memory (tens of MB) once nothing is waiting.
    const w = worker;
    worker = null;
    workerLangs = "";
    await w?.terminate().catch(() => {});
  }
}

type PageInput = { kind: "pdf"; canvas: HTMLCanvasElement } | { kind: "cbz"; page: number; blob?: Blob };

interface Recogniser {
  recognisePage(input: PageInput, langs: string[]): Promise<OcrPage>;
}

class PaddleRecogniser implements Recogniser {
  constructor(private readonly id: string) {}

  async recognisePage(input: PageInput, langs: string[]) {
    if (input.kind === "cbz") return api.ocrRecogniseCbz(this.id, input.page - 1, langs);
    const blob = await new Promise<Blob>((resolve, reject) => {
      input.canvas.toBlob((b) => b ? resolve(b) : reject(new Error("Could not encode the OCR page")), "image/png");
    });
    return api.ocrRecogniseImage(new Uint8Array(await blob.arrayBuffer()), langs);
  }
}

class TesseractRecogniser implements Recogniser {
  constructor(private readonly id: string, private readonly worker: OcrWorker) {}

  async recognisePage(input: PageInput): Promise<OcrPage> {
    let image: HTMLCanvasElement | Blob;
    if (input.kind === "pdf") image = input.canvas;
    else if (input.blob) image = input.blob;
    else {
      const r = await fetch(fileUrl.cbzPage(this.id, input.page - 1), { cache: "no-store" });
      if (!r.ok) throw new Error(`Could not read page ${input.page} (${r.status})`);
      image = await r.blob();
    }
    // Tesseract 7 puts lines under blocks and paragraphs and requires opting into that output.
    const { data } = await this.worker.recognize(image, {}, { blocks: true });
    if (!data.blocks?.length) return { text: data.text, lines: [] };
    let width: number;
    let height: number;
    if (input.kind === "pdf") ({ width, height } = input.canvas);
    else {
      try {
        const bitmap = await createImageBitmap(image);
        ({ width, height } = bitmap);
        bitmap.close();
      } catch (e) {
        // Tesseract may decode a format the WebView cannot size. Keep its text.
        console.warn("Could not size OCR page", e);
        return { text: data.text, lines: [] };
      }
    }
    const unit = (value: number) => Math.min(1, Math.max(0, value));
    const lines = data.blocks.flatMap((block) => block.paragraphs.flatMap((paragraph) =>
      paragraph.lines.map(({ bbox, text, confidence }) => {
        const x = unit(bbox.x0 / width);
        const y = unit(bbox.y0 / height);
        return {
          x, y,
          w: unit(bbox.x1 / width) - x,
          h: unit(bbox.y1 / height) - y,
          text: text.trimEnd(),
          conf: unit(confidence / 100),
        };
      }),
    ));
    return { text: data.text, lines };
  }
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
  const pdf = await openPdf(doc);
  return {
    total: pdf.numPages,
    image: async (n) => {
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
    const status = job.enginePreference === "tesseract" ? null : await refreshOcrModelStatus();
    let engine = ocrEngineFor(job.langs, job.enginePreference, status);
    patchJob(doc.id, { engine });
    let recogniser: Recogniser = engine === "paddle"
      ? new PaddleRecogniser(doc.id)
      : new TesseractRecogniser(doc.id, await getWorker(job.langs));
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
      ui.upsertTask({ id: taskId(doc.id), label: "Recognising text", detail: `${doc.title} — page ${n} of ${pages.total}`, progress: (n - 1) / pages.total, status: "running" });
      const image = await pages.image(n);
      let page: OcrPage | null;
      try {
        page = await recogniser.recognisePage(image, job.langs).catch(async (e) => {
          if (engine !== "paddle") throw e;
          if (cancelled.has(doc.id)) return null;
          // A pack can disappear after engine selection, so retry this page too.
          console.warn("Enhanced OCR failed; using Tesseract", doc.fileName, e);
          engine = "tesseract";
          patchJob(doc.id, { engine });
          recogniser = new TesseractRecogniser(doc.id, await getWorker(job.langs));
          return recogniser.recognisePage(image, job.langs);
        });
      } finally {
        if (image.kind === "pdf") image.canvas.width = image.canvas.height = 0;
      }
      if (!page || cancelled.has(doc.id)) return null;
      const text = cleanText(page.text);
      const lines = text && doc.format === "pdf"
        ? page.lines.map((line) => ({ ...line, text: cleanText(line.text) })).filter((line) => line.text)
        : undefined;
      // Every page is sent, even an empty one: the backend replaces text page by page,
      // so a re-run that stops part way keeps the old text of the pages it has not reached.
      batch.push({ locator: String(n), label: `Page ${n}`, text, lines: lines?.length ? lines : undefined });
      if (text) found++;
      const last = n === pages.total;
      if (last || n % BATCH === 0) {
        await api.indexDocumentText(doc.id, doc.contentHash, batch, false, last, {
          pageTotal: pages.total, next: n + 1, found, langs: job.langs,
        });
        batch = [];
      }
      patchJob(doc.id, { done: n, found });
    }
    if (pages.total === 0) {
      if (cancelled.has(doc.id)) return null;
      await api.indexDocumentText(doc.id, doc.contentHash, [], true, true, {
        pageTotal: 0, next: 1, found: 0, langs: job.langs,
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
