import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { isAndroidApp, requestAndroidSpeech } from "@/services/androidSystem";

export interface SpeechVoice {
  id: string;
  name: string;
  lang: string;
  default?: boolean;
}

export interface SpeechEvent {
  id: string;
  type: "start" | "end" | "error";
  message?: string;
}

export interface SpeechRequest {
  id: string;
  text: string;
  voiceId?: string;
  lang?: string;
  rate: number;
}

export interface SpeechBackend {
  kind: "windows" | "android" | "unsupported";
  supportsPause: boolean;
  getVoices(): Promise<SpeechVoice[]>;
  subscribeVoices(listener: () => void): () => void;
  subscribe(listener: (event: SpeechEvent) => void): () => void;
  speak(request: SpeechRequest): Promise<void>;
  stop(): Promise<void>;
  pause(): void;
  resume(): void;
  dispose(): void;
}

const noOp = () => {};

function windowsSpeech(synthesis: SpeechSynthesis): SpeechBackend {
  const listeners = new Set<(event: SpeechEvent) => void>();
  const voiceListeners = new Set<() => void>();
  const localVoices = () => synthesis.getVoices().filter((voice) => voice.localService);
  const voicesChanged = () => voiceListeners.forEach((listener) => listener());
  let active: SpeechSynthesisUtterance | undefined;
  let paused = false;
  let disposed = false;
  let discovery: Promise<void> | undefined;
  let finishDiscovery: (() => void) | undefined;

  function resume() {
    if (!paused) return;
    paused = false;
    synthesis.resume();
  }

  function stop() {
    if (active) {
      active = undefined;
      synthesis.cancel();
    }
    resume();
  }

  return {
    kind: "windows",
    supportsPause: true,
    async getVoices() {
      if (!disposed && !localVoices().length) {
        // WebView2 may populate its voice list after the first query.
        discovery ??= new Promise<void>((resolve) => {
          const finish = () => {
            window.clearTimeout(timeout);
            synthesis.removeEventListener("voiceschanged", checkVoices);
            discovery = undefined;
            finishDiscovery = undefined;
            resolve();
          };
          const checkVoices = () => {
            if (localVoices().length) finish();
          };
          const timeout = window.setTimeout(finish, 1500);
          finishDiscovery = finish;
          synthesis.addEventListener("voiceschanged", checkVoices);
        });
        await discovery;
      }
      if (disposed) return [];
      return localVoices().map((voice) => ({ id: voice.voiceURI, name: voice.name, lang: voice.lang, default: voice.default }));
    },
    subscribeVoices(listener) {
      if (!voiceListeners.size) synthesis.addEventListener("voiceschanged", voicesChanged);
      voiceListeners.add(listener);
      return () => {
        voiceListeners.delete(listener);
        if (!voiceListeners.size) synthesis.removeEventListener("voiceschanged", voicesChanged);
      };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async speak(request) {
      if (disposed) return;
      const voices = localVoices();
      const language = request.lang?.toLowerCase();
      const baseLanguage = language?.split("-")[0];
      const voice =
        voices.find((item) => item.voiceURI === request.voiceId) ??
        voices.find((item) => item.lang.toLowerCase() === language) ??
        voices.find((item) => item.lang.toLowerCase().split("-")[0] === baseLanguage) ??
        voices.find((item) => item.default) ??
        voices[0];
      if (!voice) throw new Error("Install a Windows speech voice to use read aloud");
      stop();
      const utterance = new window.SpeechSynthesisUtterance(request.text);
      utterance.voice = voice;
      utterance.lang = voice.lang;
      utterance.rate = request.rate;
      const report = (type: SpeechEvent["type"], message?: string) => {
        if (active !== utterance) return;
        if (type !== "start") active = undefined;
        listeners.forEach((listener) => listener({ id: request.id, type, message }));
      };
      utterance.onstart = () => report("start");
      utterance.onend = () => report("end");
      utterance.onerror = ({ error }) => report("error", `Windows speech could not continue (${error})`);
      active = utterance;
      try {
        synthesis.speak(utterance);
      } catch (error) {
        if (active === utterance) active = undefined;
        throw error;
      }
    },
    async stop() {
      stop();
    },
    pause() {
      if (!active || paused) return;
      paused = true;
      synthesis.pause();
    },
    resume,
    dispose() {
      if (disposed) return;
      disposed = true;
      stop();
      finishDiscovery?.();
      synthesis.removeEventListener("voiceschanged", voicesChanged);
      voiceListeners.clear();
      listeners.clear();
    },
  };
}

function androidSpeech(): SpeechBackend {
  const listeners = new Set<(event: SpeechEvent) => void>();
  let listening: Promise<UnlistenFn> | undefined;
  let activeId: string | undefined;
  let disposed = false;

  async function stop() {
    const utteranceId = activeId;
    activeId = undefined;
    if (utteranceId !== undefined) await requestAndroidSpeech<void>({ command: "ttsStop", args: { utteranceId } });
  }

  return {
    kind: "android",
    supportsPause: false,
    async getVoices() {
      const { voices } = await requestAndroidSpeech<{ voices: SpeechVoice[] }>({ command: "ttsVoices" });
      return voices;
    },
    subscribeVoices: () => noOp,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async speak({ id, text, voiceId, lang, rate }) {
      if (disposed) return;
      activeId = id;
      try {
        listening ??= listen<SpeechEvent>("bookshelf-android://tts-progress", ({ payload }) => {
          if (payload.id !== activeId) return;
          if (payload.type !== "start") activeId = undefined;
          listeners.forEach((listener) => listener(payload));
        }).catch((error) => {
          listening = undefined;
          throw error;
        });
        await listening;
        if (activeId !== id || disposed) return;
        await requestAndroidSpeech<void>({ command: "ttsSpeak", args: { utteranceId: id, text, voiceId, lang, rate } });
      } catch (error) {
        if (activeId === id) void stop().catch(noOp);
        throw error;
      }
    },
    stop,
    pause: noOp,
    resume: noOp,
    dispose() {
      if (disposed) return;
      disposed = true;
      listeners.clear();
      void stop().catch((error) => console.warn("Could not stop Android read aloud", error));
      void listening?.then((unlisten) => unlisten(), noOp);
    },
  };
}

export function createSpeechBackend(): SpeechBackend {
  if (isAndroidApp()) return androidSpeech();
  if (
    typeof window !== "undefined" &&
    /Windows/i.test(window.navigator.userAgent) &&
    window.speechSynthesis &&
    typeof window.SpeechSynthesisUtterance === "function"
  ) {
    return windowsSpeech(window.speechSynthesis);
  }
  return {
    kind: "unsupported",
    supportsPause: false,
    getVoices: async () => [],
    subscribeVoices: () => noOp,
    subscribe: () => noOp,
    speak: async () => {
      throw new Error("Read aloud is unavailable on this device");
    },
    stop: async () => {},
    pause: noOp,
    resume: noOp,
    dispose: noOp,
  };
}
