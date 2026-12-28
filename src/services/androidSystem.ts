import { emit, listen } from "@tauri-apps/api/event";
import { isTauri } from "@/services/api";

export const isAndroidApp = () => isTauri() && /Android/i.test(navigator.userAgent);

type Direction = "next" | "prev";
type Haptic = "tick" | "longPress";
type SpeechRequest =
  | { command: "ttsVoices" }
  | { command: "ttsSpeak"; args: { utteranceId: string; text: string; voiceId?: string; lang?: string; rate: number } }
  | { command: "ttsStop"; args: { utteranceId: string } };
type Request =
  | { command: "takePendingIntents"; id: number }
  | { command: "setSystemBars"; args: { statusColor: string; navColor: string; lightIcons: boolean } }
  | { command: "setImmersive" | "setKeepScreenOn" | "setVolumeKeys"; args: { on: boolean } }
  | { command: "haptic"; args: { kind: Haptic } }
  | { command: "backgroundTask" }
  | (SpeechRequest & { id: number });

let sent = Promise.resolve();

function request(payload: Request) {
  // Keep native commands in UI order even when Tauri emits them asynchronously.
  const dispatch = sent.then(() => emit("bookshelf-android://request", payload));
  sent = dispatch.catch(() => {});
  return dispatch;
}

function send(payload: Request) {
  if (isAndroidApp()) void request(payload).catch((e) => console.warn(`Android ${payload.command} failed`, e));
}

export function setAndroidSystemBars(color: string) {
  if (!isAndroidApp() || !/^#[\da-f]{6}$/i.test(color)) return;
  const [r, g, b] = [1, 3, 5].map((i) => {
    const value = Number.parseInt(color.slice(i, i + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  const lightIcons = 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.179;
  send({ command: "setSystemBars", args: { statusColor: color, navColor: color, lightIcons } });
}

export const setAndroidImmersive = (on: boolean) => send({ command: "setImmersive", args: { on } });
export const setAndroidKeepScreenOn = (on: boolean) => send({ command: "setKeepScreenOn", args: { on } });
export const setAndroidVolumeKeys = (on: boolean) => send({ command: "setVolumeKeys", args: { on } });
export const backgroundAndroidTask = () => send({ command: "backgroundTask" });
export const androidHaptic = (kind: Haptic = "tick") => send({ command: "haptic", args: { kind } });

export async function listenAndroidVolumeKeys(handler: (direction: Direction) => void) {
  if (!isAndroidApp()) return () => {};
  return listen<{ direction: Direction }>("bookshelf-android://volume-key", ({ payload }) => handler(payload.direction));
}

export async function listenAndroidIntents(handler: () => void) {
  if (!isAndroidApp()) return () => {};
  return listen("bookshelf-android://intents", handler);
}

let requestId = 0;
let speechDispatch = Promise.resolve();

export async function requestAndroidSpeech<T>(payload: SpeechRequest): Promise<T> {
  const id = ++requestId;
  type Reply = { id: number } & ({ value: T } | { error: string });
  let settle!: (reply: Reply) => void;
  let reject!: (error: Error) => void;
  let unlisten: (() => void) | undefined;
  let timeout: number | undefined;
  const response = new Promise<Reply>((resolve, fail) => {
    settle = resolve;
    reject = fail;
  });
  // Register the reply listener before dispatch and keep play/stop in caller order.
  const dispatch = speechDispatch.then(async () => {
    unlisten = await listen<Reply>("bookshelf-android://tts-reply", ({ payload: reply }) => {
      if (reply.id === id) settle(reply);
    });
    timeout = window.setTimeout(() => reject(new Error("Android text-to-speech did not respond")), 12000);
    await request({ ...payload, id });
  });
  speechDispatch = dispatch.catch(() => {});
  try {
    const [, reply] = await Promise.all([dispatch, response]);
    if ("error" in reply) throw new Error(reply.error);
    return reply.value;
  } finally {
    window.clearTimeout(timeout);
    unlisten?.();
  }
}

export async function takePendingAndroidIntents(): Promise<string[][]> {
  if (!isAndroidApp()) return [];
  const id = ++requestId;
  let resolve!: (batches: string[][]) => void;
  let reject!: (error: Error) => void;
  const response = new Promise<string[][]>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  const unlisten = await listen<{ id: number; batches: string[][]; error?: string }>(
    "bookshelf-android://pending-intents",
    ({ payload }) => {
      if (payload.id !== id) return;
      if (payload.error) reject(new Error(payload.error));
      else resolve(payload.batches);
    },
  );
  const timeout = window.setTimeout(() => reject(new Error("Android file handoff timed out")), 10000);
  try {
    const [, batches] = await Promise.all([request({ command: "takePendingIntents", id }), response]);
    return batches;
  } finally {
    window.clearTimeout(timeout);
    unlisten();
  }
}
