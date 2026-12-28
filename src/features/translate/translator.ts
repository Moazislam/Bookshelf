/**
 * Offline translation, main-thread side: routes (with a pivot through English), the
 * request queue, and the lifetime of the one translation worker.
 */
import type { TextLanguage } from "@/lib/language";
import { fileUrl } from "@/services/api";

export type Lang = TextLanguage;

export const LANGUAGES: { code: Lang; name: string }[] = [
  { code: "en", name: "English" },
  { code: "de", name: "German" },
  { code: "fr", name: "French" },
  { code: "ar", name: "Arabic" },
];

export const languageName = (code: Lang) => LANGUAGES.find((language) => language.code === code)!.name;
export const isLang = (value: unknown): value is Lang => LANGUAGES.some((language) => language.code === value);

/** One model: a direction inside a pack, named like Firefox's files (`deen` in pack `en-de`). */
export interface Step {
  from: Lang;
  to: Lang;
  pack: string;
  pair: string;
}

function step(from: Lang, to: Lang): Step {
  return { from, to, pack: `en-${from === "en" ? to : from}`, pair: `${from}${to}` };
}

/** Every model goes to or from English, so other pairs pivot through it (de → en → fr). */
export function planRoute(from: Lang, to: Lang): Step[] {
  if (from === to) return [];
  if (from === "en" || to === "en") return [step(from, to)];
  return [step(from, "en"), step("en", to)];
}

export function requiredPacks(from: Lang, to: Lang): string[] {
  return [...new Set(planRoute(from, to).map((s) => s.pack))];
}

export interface ModelUrls {
  model: string;
  lex: string;
  vocab: string;
}

export function modelUrls({ pack, pair }: Step): ModelUrls {
  return {
    model: fileUrl.model(pack, `model.${pair}.intgemm.alphas.bin`),
    lex: fileUrl.model(pack, `lex.50.50.${pair}.s2t.bin`),
    vocab: fileUrl.model(pack, `vocab.${pair}.spm`),
  };
}

/** A long selection is cut here: the card is for a passage, not a chapter. */
export const MAX_CHARS = 5000;

const SENTENCE_END = /[.!?:;…"'»”’)\]]$/;

/**
 * Split selected text into paragraphs. Blank lines always separate paragraphs. A single line
 * break separates them only after sentence-ending punctuation; otherwise it is a line wrapped
 * by the page (PDFs especially) and becomes a space.
 */
export function splitParagraphs(text: string, limit = MAX_CHARS): { paragraphs: string[]; truncated: boolean } {
  const paragraphs: string[] = [];
  let length = 0;
  let truncated = false;
  for (const block of text.replace(/\r\n?/g, "\n").split(/\n[ \t ]*\n/)) {
    let current = "";
    const flush = () => {
      const paragraph = current.replace(/[ \t ]+/g, " ").trim();
      current = "";
      if (!paragraph || truncated) return;
      if (length + paragraph.length > limit) {
        truncated = true;
        const room = limit - length;
        // Cut at the last sentence or word that still fits.
        const cut = paragraph.slice(0, room);
        const sentence = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
        const end = sentence > room / 2 ? sentence + 1 : cut.lastIndexOf(" ");
        const kept = (end > 0 ? cut.slice(0, end) : cut).trim();
        if (kept) paragraphs.push(kept);
        length = limit;
        return;
      }
      paragraphs.push(paragraph);
      length += paragraph.length;
    };
    for (const raw of block.split("\n")) {
      const line = raw.trim();
      if (!line) continue;
      current = current ? `${current} ${line}` : line;
      if (SENTENCE_END.test(line)) flush();
    }
    flush();
  }
  return { paragraphs, truncated };
}

// Worker protocol ---------------------------------------------------------------

export type WorkerRequest =
  | { type: "translate"; id: number; route: { key: string; models: (ModelUrls & { from: Lang; to: Lang })[] }; paragraphs: string[] }
  | { type: "cancel"; id: number };

export interface Timings {
  /** Fetching and compiling the engine; 0 when it was already running. */
  engineMs: number;
  /** Fetching the model files and loading them into the engine; 0 when the route was loaded. */
  modelMs: number;
  translateMs: number;
}

export type WorkerResponse =
  | { type: "paragraph"; id: number; index: number; text: string }
  | { type: "done"; id: number; timings: Timings }
  | { type: "cancelled"; id: number }
  | { type: "error"; id: number; code: TranslateErrorCode; message: string };

export type TranslateErrorCode = "missing-pack" | "engine" | "cancelled";

export class TranslateError extends Error {
  constructor(
    readonly code: TranslateErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "TranslateError";
  }
}

// Queue and worker ----------------------------------------------------------------

/** The worker holds ~80–200 MB of WASM heap; give it back when translation goes unused. */
export const IDLE_MS = 2 * 60 * 1000;

interface Job {
  id: number;
  from: Lang;
  to: Lang;
  paragraphs: string[];
  signal?: AbortSignal;
  onParagraph?: (index: number, text: string) => void;
  resolve: (result: { paragraphs: string[]; timings: Timings }) => void;
  reject: (error: unknown) => void;
  results: string[];
}

let worker: Worker | null = null;
let idleTimer: ReturnType<typeof setTimeout> | undefined;
let nextId = 1;
const queue: Job[] = [];
let active: Job | null = null;

function startWorker() {
  const created = new Worker(new URL("./translate.worker.ts", import.meta.url), { type: "module", name: "translate" });
  created.onmessage = (event: MessageEvent<WorkerResponse>) => onMessage(event.data);
  created.onerror = (event) => {
    event.preventDefault();
    stopWorker();
    fail(new TranslateError("engine", event.message || "The translation engine stopped."));
  };
  return created;
}

function stopWorker() {
  clearTimeout(idleTimer);
  worker?.terminate();
  worker = null;
}

function fail(error: TranslateError) {
  const job = active;
  active = null;
  job?.reject(error);
  pump();
}

function onMessage(message: WorkerResponse) {
  const job = active;
  if (!job || message.id !== job.id) return;
  switch (message.type) {
    case "paragraph":
      job.results[message.index] = message.text;
      job.onParagraph?.(message.index, message.text);
      return;
    case "done":
      active = null;
      job.resolve({ paragraphs: job.results, timings: message.timings });
      break;
    case "cancelled":
      active = null;
      job.reject(new TranslateError("cancelled", "Translation cancelled"));
      break;
    case "error":
      active = null;
      job.reject(new TranslateError(message.code, message.message));
      // A failed engine can be in any state; start clean next time.
      if (message.code === "engine") stopWorker();
      break;
  }
  pump();
}

function pump() {
  if (active) return;
  const job = queue.shift();
  if (!job) {
    clearTimeout(idleTimer);
    if (worker) idleTimer = setTimeout(stopWorker, IDLE_MS);
    return;
  }
  clearTimeout(idleTimer);
  active = job;
  worker ??= startWorker();
  const steps = planRoute(job.from, job.to);
  const request: WorkerRequest = {
    type: "translate",
    id: job.id,
    route: { key: steps.map((s) => s.pair).join(">"), models: steps.map((s) => ({ from: s.from, to: s.to, ...modelUrls(s) })) },
    paragraphs: job.paragraphs,
  };
  worker.postMessage(request);
}

/**
 * Translate paragraphs, one request at a time. Paragraphs arrive through `onParagraph` as
 * they finish; aborting drops a queued request or stops a running one between paragraphs.
 */
export function translateParagraphs(
  paragraphs: string[],
  from: Lang,
  to: Lang,
  options: { signal?: AbortSignal; onParagraph?: (index: number, text: string) => void } = {},
): Promise<{ paragraphs: string[]; timings: Timings }> {
  if (from === to || !paragraphs.length) {
    return Promise.resolve({ paragraphs: [...paragraphs], timings: { engineMs: 0, modelMs: 0, translateMs: 0 } });
  }
  if (options.signal?.aborted) return Promise.reject(new TranslateError("cancelled", "Translation cancelled"));
  return new Promise((resolve, reject) => {
    const job: Job = { id: nextId++, from, to, paragraphs, results: [], resolve, reject, ...options };
    options.signal?.addEventListener(
      "abort",
      () => {
        if (active === job) {
          worker?.postMessage({ type: "cancel", id: job.id } satisfies WorkerRequest);
        } else if (queue.includes(job)) {
          queue.splice(queue.indexOf(job), 1);
          reject(new TranslateError("cancelled", "Translation cancelled"));
        }
      },
      { once: true },
    );
    queue.push(job);
    pump();
  });
}
