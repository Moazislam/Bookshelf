import { create } from "zustand";

export interface BookShelfRelease {
  version: string;
  url: string;
  description: string;
}

interface UpdatesState {
  latest: BookShelfRelease | null;
  checkedAt: number | null;
  available: boolean;
  currentVersion: string | null;
  checking: boolean;
}

export const useUpdates = create<UpdatesState>(() => ({
  latest: null,
  checkedAt: null,
  available: false,
  currentVersion: null,
  checking: false,
}));
