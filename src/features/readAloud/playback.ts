import { pickSpeechLanguage } from "./language";
import { segmentSentences, type ReadAloudSentence } from "./sentences";
import type { SpeechBackend } from "./speech";

export interface ReadAloudPage {
  text: string;
  language?: string | null;
  /** Starting position in the source text, such as the top of a scrolled viewport. */
  start?: number;
}

export interface ReadAloudPlaybackState {
  status: "idle" | "loading" | "playing" | "paused" | "finished" | "error";
  page: ReadAloudPage | null;
  sentence: ReadAloudSentence | null;
  index: number;
  language: string;
  error?: string;
}

export const EMPTY_READ_ALOUD_PLAYBACK: ReadAloudPlaybackState = {
  status: "idle",
  page: null,
  sentence: null,
  index: -1,
  language: "en",
};

type PlaybackIntent = "idle" | "playing" | "paused";
type PageLoader = (signal: AbortSignal) => Promise<ReadAloudPage | null>;
type SpeechOptions = Omit<Parameters<SpeechBackend["speak"]>[0], "id" | "text">;

interface PlaybackOptions {
  backend: SpeechBackend;
  loadNextPage?: PageLoader;
  loadPreviousPage?: PageLoader;
  getSpeechOptions: (language: string) => SpeechOptions;
  onChange: (state: ReadAloudPlaybackState) => void;
}

interface Utterance {
  id: string;
  chunks: string[];
  position: number;
  options: SpeechOptions;
}

let utteranceCount = 0;

/** Very long lines can exceed engine input limits. Keep their chunks within one sentence. */
function speechChunks(text: string): string[] {
  const limit = 600;
  const chunks: string[] = [];
  let start = 0;
  while (start + limit < text.length) {
    const space = text.lastIndexOf(" ", start + limit);
    let end = space >= start + limit / 2 ? space : start + limit;
    if (/[\uD800-\uDBFF]/u.test(text[end - 1])) end -= 1;
    chunks.push(text.slice(start, end));
    start = text[end] === " " ? end + 1 : end;
  }
  if (start < text.length) chunks.push(text.slice(start));
  return chunks;
}

function preparePage(page: ReadAloudPage) {
  const start = page.start ?? 0;
  const language = pickSpeechLanguage(page.text.slice(start, start + 4_000), page.language);
  return { language, sentences: segmentSentences(page.text, language) };
}

export function createReadAloudPlayback({ backend, loadNextPage, loadPreviousPage, getSpeechOptions, onChange }: PlaybackOptions) {
  let state = EMPTY_READ_ALOUD_PLAYBACK;
  let queue: ReadAloudSentence[] = [];
  let pageLanguage = state.language;
  let firstIndex = 0;
  let active: Utterance | undefined;
  let continuation: (() => void) | undefined;
  let pendingStop: Promise<void> | undefined;
  let loading: { controller: AbortController; intent: PlaybackIntent } | undefined;
  let revision = 0;
  let disposed = false;

  function update(patch: Partial<ReadAloudPlaybackState>) {
    state = { ...state, ...patch };
    onChange(state);
  }

  function stopSpeech() {
    if (pendingStop) return;
    // Replacement utterances wait on this stop even if the user skips several sentences quickly.
    const stopped = backend.stop();
    pendingStop = stopped;
    const clear = () => {
      pendingStop = undefined;
    };
    void stopped.then(clear, clear);
  }

  function interrupt() {
    revision += 1;
    loading?.controller.abort();
    loading = undefined;
    continuation = undefined;
    const wasSpeaking = !!active;
    active = undefined;
    if (wasSpeaking) stopSpeech();
  }

  function reportError(error: unknown) {
    interrupt();
    const message = error instanceof Error ? error.message : typeof error === "string" ? error : "Speech playback failed.";
    update({ status: "error", error: message });
  }

  async function speakChunk(chunks: string[], position: number, options: SpeechOptions) {
    const id = `read-aloud-${++utteranceCount}`;
    active = { id, chunks, position, options };
    try {
      await backend.speak({ ...options, id, text: chunks[position] });
    } catch (error) {
      if (active?.id === id) reportError(error);
    }
  }

  async function speakSentence() {
    const sentence = state.sentence;
    if (!sentence) return;
    const requested = revision;
    try {
      if (pendingStop) await pendingStop;
      if (disposed || revision !== requested || state.status !== "playing") return;
      const { language } = state;
      const options = getSpeechOptions(language);
      void speakChunk(speechChunks(sentence.text), 0, { ...options, lang: options.lang ?? language });
    } catch (error) {
      if (!disposed && revision === requested) reportError(error);
    }
  }

  function selectSentence(index: number, status: PlaybackIntent, page = state.page) {
    const sentence = queue[index] ?? null;
    const language = sentence ? pickSpeechLanguage(sentence.text, pageLanguage) : pageLanguage;
    update({ page, index, sentence, language, status, error: undefined });
    if (status === "playing") void speakSentence();
  }

  function setPreparedPage(page: ReadAloudPage, prepared: ReturnType<typeof preparePage>, index: number, status: PlaybackIntent) {
    queue = prepared.sentences;
    pageLanguage = prepared.language;
    firstIndex = index;
    selectSentence(index, status, page);
  }

  async function loadPage(load: PageLoader, step: -1 | 1, intent: PlaybackIntent) {
    const request = { controller: new AbortController(), intent };
    const { signal } = request.controller;
    loading = request;
    update({ status: "loading", error: undefined });
    try {
      while (!signal.aborted) {
        const page = await load(signal);
        if (signal.aborted) return;
        if (!page) break;
        const prepared = preparePage(page);
        if (!prepared.sentences.length) continue;
        loading = undefined;
        setPreparedPage(page, prepared, step === 1 ? 0 : prepared.sentences.length - 1, request.intent);
        return;
      }
      if (signal.aborted) return;
      loading = undefined;
      if (step === -1) selectSentence(0, request.intent);
      else update({ status: "finished", sentence: queue[state.index] ?? null });
    } catch (error) {
      if (!signal.aborted) reportError(error);
    } finally {
      if (loading === request) loading = undefined;
    }
  }

  function move(step: -1 | 1, intent: PlaybackIntent) {
    if (disposed || loading || !state.sentence) return;
    const index = state.index + step;
    interrupt();
    if (index >= 0 && index < queue.length) {
      selectSentence(index, intent);
      return;
    }
    const load = step === 1 ? loadNextPage : loadPreviousPage;
    if (load) void loadPage(load, step, intent);
    else if (step === -1) selectSentence(0, intent);
    else update({ status: "finished" });
  }

  const unsubscribe = backend.subscribe((event) => {
    if (!active || event.id !== active.id || event.type === "start") return;
    const spoken = active;
    active = undefined;
    if (event.type === "error") {
      reportError(event.message ?? "Speech playback failed.");
      return;
    }
    const next = () => {
      if (spoken.position + 1 < spoken.chunks.length) void speakChunk(spoken.chunks, spoken.position + 1, spoken.options);
      else move(1, "playing");
    };
    if (state.status === "paused") continuation = next;
    else next();
  });

  function play() {
    if (disposed || state.status === "playing") return;
    if (loading) {
      loading.intent = "playing";
      update({ status: "loading" });
      return;
    }
    if (!state.sentence) return;
    if (state.status === "finished") {
      selectSentence(firstIndex, "playing");
      return;
    }
    update({ status: "playing", error: undefined });
    if (active) backend.resume();
    else if (continuation) {
      const next = continuation;
      continuation = undefined;
      next();
    } else void speakSentence();
  }

  function navigationIntent(): PlaybackIntent {
    if (state.status === "finished") return "paused";
    return state.status === "playing" || state.status === "paused" ? state.status : "idle";
  }

  return {
    setPage(page: ReadAloudPage | null) {
      if (disposed) return;
      interrupt();
      if (!page) {
        queue = [];
        firstIndex = 0;
        update({ ...EMPTY_READ_ALOUD_PLAYBACK, error: undefined });
        return;
      }
      const prepared = preparePage(page);
      const start = page.start ?? 0;
      const found = prepared.sentences.findIndex((sentence) => sentence.end > start);
      const index = found === -1 ? prepared.sentences.length - 1 : found;
      setPreparedPage(page, prepared, index, "idle");
    },
    play,
    pause() {
      if (disposed) return;
      if (loading) {
        loading.intent = "paused";
        update({ status: "paused", sentence: null });
        return;
      }
      if (state.status !== "playing") return;
      if (!active || !backend.supportsPause) interrupt();
      update({ status: "paused" });
      if (active) backend.pause();
    },
    resume: play,
    previous() {
      move(-1, navigationIntent());
    },
    next() {
      if (state.status !== "finished") move(1, navigationIntent());
    },
    restart() {
      if (disposed || loading || (state.status !== "playing" && state.status !== "paused")) return;
      interrupt();
      if (state.status === "playing") void speakSentence();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      interrupt();
      unsubscribe();
      const disposeBackend = () => backend.dispose();
      if (pendingStop) void pendingStop.then(disposeBackend, disposeBackend);
      else disposeBackend();
    },
  };
}
