import { create } from "zustand";

export interface DefineRequest {
  word: string;
  /** Viewport rect of the selected word. */
  rect: { x: number; y: number; w: number; h: number };
}

interface DefineState {
  request: DefineRequest | null;
  open: (request: DefineRequest) => void;
  close: () => void;
}

export const useDefine = create<DefineState>((set) => ({
  request: null,
  open: (request) => set({ request }),
  close: () => set({ request: null }),
}));
