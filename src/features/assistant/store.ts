import { create } from "zustand";
import { currentReaderFocus } from "@/features/reading/cardFocus";
import type { ReadingSpeed } from "./calculators";
import type { AssistantTurn } from "./types";

const MAX_TURNS = 30;
export const GLOBAL_THREAD_KEY = "__global__";

export interface InspectRequest {
  seq: number;
  text: string;
  rect: { x: number; y: number; w: number; h: number };
  docId: string;
  docTitle: string;
  language: string | null;
  returnFocus: HTMLElement | null;
}

interface AssistantState {
  threads: Record<string, AssistantTurn[]>;
  globalDocId: string | null;
  inspect: InspectRequest | null;
  /** Optional queued prompt handed off from InspectCard -> Reader Ask tab. */
  pendingReaderPrompt: { docId: string; prompt: string; seq: number } | null;
  appendTurn: (scopeKey: string, turn: AssistantTurn) => void;
  setTurnSpeed: (scopeKey: string, turnId: string, speed: ReadingSpeed) => void;
  clearThread: (scopeKey: string) => void;
  setGlobalDocId: (docId: string | null) => void;
  queueReaderPrompt: (docId: string, prompt: string) => void;
  consumeReaderPrompt: (docId: string) => string | null;
}

let inspectSeq = 0;
let promptSeq = 0;

export const useAssistant = create<AssistantState>((set, get) => ({
  threads: {},
  globalDocId: null,
  inspect: null,
  pendingReaderPrompt: null,
  appendTurn: (scopeKey, turn) =>
    set((state) => {
      const existing = state.threads[scopeKey] ?? [];
      return {
        threads: {
          ...state.threads,
          [scopeKey]: [...existing, turn].slice(-MAX_TURNS),
        },
      };
    }),
  setTurnSpeed: (scopeKey, turnId, speed) =>
    set((state) => {
      const turns = state.threads[scopeKey];
      if (!turns) return state;
      return {
        threads: {
          ...state.threads,
          [scopeKey]: turns.map((turn) => {
            if (turn.id !== turnId || turn.context?.request.kind !== "reading_time") return turn;
            const request = {
              ...turn.context.request,
              customWpm: speed.unit === "WPM" ? speed.value : undefined,
              customPph: speed.unit === "pages/hr" ? speed.value : undefined,
            };
            return { ...turn, context: { ...turn.context, request } };
          }),
        },
      };
    }),
  clearThread: (scopeKey) =>
    set((state) => {
      const next = { ...state.threads };
      delete next[scopeKey];
      return { threads: next };
    }),
  setGlobalDocId: (globalDocId) => set({ globalDocId }),
  queueReaderPrompt: (docId, prompt) => set({ pendingReaderPrompt: { docId, prompt, seq: ++promptSeq } }),
  consumeReaderPrompt: (docId) => {
    const pending = get().pendingReaderPrompt;
    if (!pending || pending.docId !== docId) return null;
    set({ pendingReaderPrompt: null });
    return pending.prompt;
  },
}));

export function openInspect(request: Omit<InspectRequest, "seq" | "returnFocus">) {
  useAssistant.setState({
    inspect: { ...request, seq: ++inspectSeq, returnFocus: currentReaderFocus() },
  });
}

export function closeInspect() {
  useAssistant.setState({ inspect: null });
}
