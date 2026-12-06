import { create } from "zustand";
import { api, type LanguagePack } from "@/services/api";

interface LanguagesState {
  packs: LanguagePack[] | null;
  /** Pack id to bytes received. Lives here so leaving Settings doesn't lose a running download. */
  downloads: Record<string, { received: number; total: number }>;
}

export const useLanguages = create<LanguagesState>(() => ({ packs: null, downloads: {} }));

export async function refreshLanguages() {
  try {
    useLanguages.setState({ packs: await api.languageStatus() });
  } catch {
    // Outside the desktop and Android apps there are no packs to show.
  }
}

export async function downloadLanguagePack(id: string) {
  if (useLanguages.getState().downloads[id]) return;
  const patch = (value: { received: number; total: number } | null) =>
    useLanguages.setState((s) => {
      const downloads = { ...s.downloads };
      if (value) downloads[id] = value;
      else delete downloads[id];
      return { downloads };
    });
  patch({ received: 0, total: 0 });
  let unlisten: (() => void) | undefined;
  try {
    unlisten = await api.onLanguagePackProgress(({ pack, received, total }) => {
      if (pack === id) patch({ received, total });
    });
    await api.languageDownload(id);
  } finally {
    unlisten?.();
    patch(null);
    await refreshLanguages();
  }
}
