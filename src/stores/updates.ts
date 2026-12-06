import { create } from "zustand";

export interface BookShelfRelease {
  version: string;
  url: string;
  description: string;
}

type Installation =
  | { phase: "preparing" }
  | { phase: "downloading"; percentage: number | null }
  | { phase: "installing" }
  | { phase: "restart" | "restarting"; release: BookShelfRelease };

interface UpdatesState {
  latest: BookShelfRelease | null;
  checkedAt: number | null;
  available: boolean;
  currentVersion: string | null;
  checking: boolean;
  checkError: string | null;
  upToDate: boolean;
  installation: Installation | null;
}

export const useUpdates = create<UpdatesState>(() => ({
  latest: null,
  checkedAt: null,
  available: false,
  currentVersion: null,
  checking: false,
  checkError: null,
  upToDate: false,
  installation: null,
}));
