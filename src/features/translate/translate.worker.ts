/**
 * Offline translation worker. Runs Firefox's Bergamot WASM build the way Firefox's
 * `translations-engine.worker.js` does (see ./vendor/README.md): the engine loads once,
 * and one route (one model, or two for a pivot through English) stays loaded at a time.
 */
import glueSource from "./vendor/bergamot-translator.js?raw";
import wasmUrl from "./vendor/bergamot-translator.wasm?url";
import type { Timings, WorkerRequest, WorkerResponse } from "./translator";

// Just the parts of the Bergamot (embind) API this worker uses.
interface Deletable {
  delete(): void;
}
interface AlignedMemory extends Deletable {
  getByteArrayView(): Uint8Array;
}
interface Vector<T> extends Deletable {
  push_back(value: T): void;
  size(): number;
  get(index: number): T;
}
interface Response extends Deletable {
  getTranslatedText(): string;
}
type TranslationModel = Deletable;
interface BlockingService extends Deletable {
  translate(model: TranslationModel, messages: Vector<string>, options: Vector<ResponseOptions>): Vector<Response>;
  translateViaPivoting(
    first: TranslationModel,
    second: TranslationModel,
    messages: Vector<string>,
    options: Vector<ResponseOptions>,
  ): Vector<Response>;
}
interface ResponseOptions {
  qualityScores: boolean;
  alignment: boolean;
  html: boolean;
}
interface Bergamot {
  AlignedMemory: new (size: number, alignment: number) => AlignedMemory;
  AlignedMemoryList: new () => Vector<AlignedMemory>;
  TranslationModel: new (
    from: string,
    to: string,
    config: string,
    model: AlignedMemory,
    shortlist: AlignedMemory | null,
    vocabs: Vector<AlignedMemory>,
    qualityModel: AlignedMemory | null,
  ) => TranslationModel;
  BlockingService: new (options: { cacheSize: number }) => BlockingService;
  VectorString: new () => Vector<string>;
  VectorResponseOptions: new () => Vector<ResponseOptions>;
}
type LoadBergamot = (module: Record<string, unknown>) => Bergamot;

type Route = Extract<WorkerRequest, { type: "translate" }>["route"];

class MissingPackError extends Error {}

const post = (message: WorkerResponse) => self.postMessage(message);

let engine: Promise<{ bergamot: Bergamot; service: BlockingService }> | null = null;
let loaded: { key: string; models: TranslationModel[] } | null = null;
const cancelled = new Set<number>();
/** Requests run one after another, even though messages arrive while one is awaiting. */
let tail: Promise<void> = Promise.resolve();

/**
 * The glue is a classic script that stores the WASM exports on `this`, which is the worker
 * global there but `undefined` in module code. Point it at `globalThis`, then import it.
 */
async function loadGlue(): Promise<LoadBergamot> {
  const marker = "var global_object = this;";
  if (!glueSource.includes(marker)) throw new Error("Unexpected bergamot-translator.js: see vendor/README.md");
  const source = glueSource.replace(marker, "var global_object = globalThis;") + "\nexport default loadBergamot;\n";
  const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
  try {
    return (await import(/* @vite-ignore */ url)).default as LoadBergamot;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function fetchBytes(url: string) {
  const response = await fetch(url);
  if (response.status === 404) throw new MissingPackError(`Missing model file ${url.split("/").pop()}`);
  if (!response.ok) throw new Error(`Could not read ${url.split("/").pop()} (${response.status})`);
  return response.arrayBuffer();
}

function startEngine() {
  return (engine ??= (async () => {
    const [load, wasmBinary] = await Promise.all([loadGlue(), fetchBytes(wasmUrl)]);
    const bergamot = await new Promise<Bergamot>((resolve, reject) => {
      const module = load({
        // Firefox started at 234 MB; it now starts at 40 MiB and grows (bug 1988279). Phones
        // gain the most: the heap only grows as far as the loaded models need.
        INITIAL_MEMORY: 40 * 1024 * 1024,
        print: () => {},
        printErr: (message: string) => console.warn("[bergamot]", message),
        onAbort: (what: unknown) => reject(new Error(`The translation engine stopped: ${String(what)}`)),
        onRuntimeInitialized: async () => {
          // Let `module` finish initialising before handing it out.
          await Promise.resolve();
          resolve(module);
        },
        wasmBinary,
      });
    });
    return { bergamot, service: new bergamot.BlockingService({ cacheSize: 0 }) };
  })().catch((error) => {
    engine = null;
    throw error;
  }));
}

/** Firefox's Marian settings for its intgemm "alphas" models. */
const CONFIG = {
  "beam-size": "1",
  normalize: "1.0",
  "word-penalty": "0",
  "max-length-break": "128",
  "mini-batch-words": "1024",
  workspace: "128",
  "max-length-factor": "2.0",
  "skip-cost": "true",
  "cpu-threads": "0",
  quiet: "true",
  "quiet-translation": "true",
  "gemm-precision": "int8shiftAlphaAll",
  alignment: "soft",
};
// Marian parses this as YAML and needs the indentation Firefox gives it.
const INDENT = "            ";
const configText =
  "\n" +
  Object.entries(CONFIG)
    .map(([key, value]) => `${INDENT}${key}: ${value}\n`)
    .join("") +
  INDENT;

function aligned(bergamot: Bergamot, bytes: ArrayBuffer, alignment: number) {
  const memory = new bergamot.AlignedMemory(bytes.byteLength, alignment);
  memory.getByteArrayView().set(new Uint8Array(bytes));
  return memory;
}

async function loadRoute(bergamot: Bergamot, route: Route) {
  if (loaded?.key === route.key) return;
  const files = await Promise.all(route.models.map((m) => Promise.all([fetchBytes(m.model), fetchBytes(m.lex), fetchBytes(m.vocab)])));
  // Free the old route before the new one takes its share of the heap.
  loaded?.models.forEach((model) => model.delete());
  loaded = null;
  const models = route.models.map(({ from, to }, index) => {
    const [model, lex, vocab] = files[index];
    const memories = [aligned(bergamot, model, 256), aligned(bergamot, lex, 64), aligned(bergamot, vocab, 64)];
    const vocabs = new bergamot.AlignedMemoryList();
    vocabs.push_back(memories[2]);
    const translationModel = new bergamot.TranslationModel(from, to, configText, memories[0], memories[1], vocabs, null);
    // The model moves the bytes out of these (service_bindings.cpp); free the empty shells.
    vocabs.delete();
    memories.forEach((memory) => memory.delete());
    return translationModel;
  });
  loaded = { key: route.key, models };
}

function translateOne(bergamot: Bergamot, service: BlockingService, text: string) {
  const messages = new bergamot.VectorString();
  const options = new bergamot.VectorResponseOptions();
  let responses: Vector<Response> | undefined;
  try {
    messages.push_back(text);
    options.push_back({ qualityScores: false, alignment: true, html: false });
    const [first, second] = loaded!.models;
    responses = second ? service.translateViaPivoting(first, second, messages, options) : service.translate(first, messages, options);
    // `get` returns a copy of the C++ Response, which needs freeing too.
    const response = responses.get(0);
    try {
      return response.getTranslatedText();
    } finally {
      response.delete();
    }
  } finally {
    messages.delete();
    options.delete();
    responses?.delete();
  }
}

async function run({ id, route, paragraphs }: Extract<WorkerRequest, { type: "translate" }>) {
  const timings: Timings = { engineMs: 0, modelMs: 0, translateMs: 0 };
  try {
    let started = performance.now();
    const fresh = !engine;
    const { bergamot, service } = await startEngine();
    if (fresh) timings.engineMs = performance.now() - started;
    started = performance.now();
    const reload = loaded?.key !== route.key;
    await loadRoute(bergamot, route);
    if (reload) timings.modelMs = performance.now() - started;
    for (const [index, paragraph] of paragraphs.entries()) {
      // Let a cancel message in between paragraphs; one paragraph is a blocking call.
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (cancelled.delete(id)) return post({ type: "cancelled", id });
      started = performance.now();
      const text = paragraph.trim() ? translateOne(bergamot, service, paragraph) : "";
      timings.translateMs += performance.now() - started;
      post({ type: "paragraph", id, index, text });
    }
    post({ type: "done", id, timings });
  } catch (error) {
    const missing = error instanceof MissingPackError;
    post({ type: "error", id, code: missing ? "missing-pack" : "engine", message: error instanceof Error ? error.message : String(error) });
  } finally {
    cancelled.delete(id);
  }
}

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const request = event.data;
  if (request.type === "cancel") cancelled.add(request.id);
  else tail = tail.then(() => run(request));
};
