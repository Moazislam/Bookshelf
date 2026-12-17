import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { PendingSelection, ReaderReadAloud } from "@/features/reading/store";
import { useSetting, useSettings, type Settings } from "@/stores/settings";
import { matchesSpeechLanguage, pickSpeechVoice, speechLanguageKey } from "./language";
import { createReadAloudPlayback, EMPTY_READ_ALOUD_PLAYBACK, type ReadAloudPage, type ReadAloudPlaybackState } from "./playback";
import { hasSpeechText } from "./sentences";
import { createSpeechBackend, type SpeechVoice } from "./speech";

interface ReadingInput {
  source: ReaderReadAloud;
  selection?: PendingSelection;
  controller: AbortController;
}

function createSession(onPlayback: (state: ReadAloudPlaybackState) => void, onVoices: (voices: SpeechVoice[]) => void) {
  const backend = createSpeechBackend();
  let voices: SpeechVoice[] | undefined;
  let voiceRequest = 0;
  let input: ReadingInput | undefined;
  let disposed = false;
  let highlighted: { page: ReadAloudPage; start: number } | undefined;
  const clearHighlight = () => {
    if (!highlighted) return;
    input?.source.clearHighlight();
    highlighted = undefined;
  };
  const playback = createReadAloudPlayback({
    backend,
    loadNextPage: async (signal) => (input && !input.selection ? (input.source.loadNextPage?.(signal) ?? null) : null),
    loadPreviousPage: async (signal) => (input && !input.selection ? (input.source.loadPreviousPage?.(signal) ?? null) : null),
    getSpeechOptions: (language) => {
      const settings = useSettings.getState().values;
      const voice = pickSpeechVoice(voices ?? [], language, settings["readAloud.voices"][speechLanguageKey(language)]);
      return { voiceId: voice?.id, lang: voice?.lang ?? language, rate: settings["readAloud.rate"] };
    },
    onChange: (state) => {
      if (disposed) return;
      const { page, sentence, status } = state;
      if (input && page && sentence && (status === "playing" || status === "paused")) {
        if (highlighted?.page !== page || highlighted.start !== sentence.start) {
          input.source.highlight(page, sentence.start, sentence.end);
          highlighted = { page, start: sentence.start };
        }
      } else clearHighlight();
      onPlayback(state);
    },
  });
  const refreshVoices = async () => {
    const requested = ++voiceRequest;
    const available = await backend.getVoices().catch(() => []);
    if (disposed || requested !== voiceRequest) return;
    voices = available;
    onVoices(available);
  };
  const unsubscribeVoices = backend.subscribeVoices(() => {
    void refreshVoices();
  });
  // Android's speech engine can miss the first voice request while it starts up. Once it speaks, it is ready.
  const unsubscribeStart = backend.subscribe((event) => {
    if (event.type === "start" && !voices?.length) void refreshVoices();
  });
  const close = () => {
    input?.controller.abort();
    clearHighlight();
    input = undefined;
    playback.setPage(null);
  };
  return {
    playback,
    close,
    start: async (source: ReaderReadAloud, selection?: PendingSelection) => {
      close();
      if (backend.kind === "unsupported") return "Read aloud is unavailable";
      const controller = new AbortController();
      input = { source, selection, controller };
      try {
        const page = selection ? source.getSelection(selection) : source.getCurrentPage(controller.signal);
        const [initial] = await Promise.all([page, backend.kind === "android" || !voices?.length ? refreshVoices() : undefined]);
        if (controller.signal.aborted) return;
        if (!initial || !hasSpeechText(initial.text)) return "No text to read";
        playback.setPage(initial);
        playback.play();
      } catch {
        if (!controller.signal.aborted) return "Could not start reading";
      }
    },
    dispose: () => {
      input?.controller.abort();
      clearHighlight();
      disposed = true;
      unsubscribeVoices();
      unsubscribeStart();
      playback.dispose();
    },
  };
}

export function useReadAloud(documentId: string | undefined) {
  const session = useRef<ReturnType<typeof createSession>>(undefined);
  const request = useRef(0);
  const [open, setOpen] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [message, setMessage] = useState<string>();
  const [state, setState] = useState(EMPTY_READ_ALOUD_PLAYBACK);
  const [voices, setVoices] = useState<SpeechVoice[]>([]);
  const rate = useSetting("readAloud.rate");
  const savedVoices = useSetting("readAloud.voices");

  useLayoutEffect(() => {
    setOpen(false);
    setPreparing(false);
    setMessage(undefined);
    setState(EMPTY_READ_ALOUD_PLAYBACK);
    setVoices([]);
    return () => {
      request.current++;
      session.current?.dispose();
      session.current = undefined;
    };
  }, [documentId]);

  const close = useCallback(() => {
    request.current++;
    session.current?.close();
    setOpen(false);
    setPreparing(false);
    setMessage(undefined);
  }, []);

  const start = (source: ReaderReadAloud, selection?: PendingSelection) => {
    const generation = ++request.current;
    const current = (session.current ??= createSession(setState, setVoices));
    setOpen(true);
    setPreparing(true);
    setMessage(undefined);
    void current.start(source, selection).then((problem) => {
      if (request.current !== generation) return;
      setPreparing(false);
      setMessage(problem);
    });
  };

  const matchingVoices = voices.filter((voice) => matchesSpeechLanguage(voice, state.language));
  const languageKey = speechLanguageKey(state.language);
  return {
    open,
    start,
    close,
    state,
    rate,
    preparing,
    message,
    voices: matchingVoices.length ? matchingVoices : voices,
    voice: pickSpeechVoice(voices, state.language, savedVoices[languageKey]),
    missingVoice: !preparing && Boolean(state.language && state.page) && matchingVoices.length === 0,
    toggle: () => {
      const playback = session.current?.playback;
      if (state.status === "playing" || state.status === "loading") playback?.pause();
      else if (state.status === "paused") playback?.resume();
      else playback?.play();
    },
    previous: () => session.current?.playback.previous(),
    next: () => session.current?.playback.next(),
    setRate: (value: Settings["readAloud.rate"]) => {
      useSettings.getState().set("readAloud.rate", value);
      session.current?.playback.restart();
    },
    setVoice: (voiceId: string) => {
      const { values, set } = useSettings.getState();
      set("readAloud.voices", { ...values["readAloud.voices"], [languageKey]: voiceId });
      session.current?.playback.restart();
    },
  };
}
