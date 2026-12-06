import { create } from "zustand";
import { currentReaderFocus } from "@/features/reading/cardFocus";

export interface DefineRequest {
  word: string;
  /** Viewport rect of the selected word. */
  rect: { x: number; y: number; w: number; h: number };
  returnFocus: HTMLElement | null;
}

interface DefineState {
  request: DefineRequest | null;
  open: (request: Omit<DefineRequest, "returnFocus">) => void;
  close: () => void;
}

export const useDefine = create<DefineState>((set) => ({
  request: null,
  open: (request) => set({ request: { ...request, returnFocus: currentReaderFocus() } }),
  close: () => set({ request: null }),
}));
