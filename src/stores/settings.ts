import { create } from "zustand";
import { api, isMobile } from "@/services/api";
import { migrateReadingWidth, type ReadingWidth } from "@/features/reading/typography";
import {
  normalizeLayoutDirection,
  resolveLayoutDirection,
  type LayoutDirection,
  type LayoutDirectionPreference,
} from "@/lib/layoutDirection";
import { normalizeUiTextSize, UI_TEXT_SIZE_SCALE, type UiTextSize } from "./uiTextSize";

export type ThemeMode = "system" | "light" | "dark";
export type Accent = "ember" | "ink" | "moss" | "plum" | "slate";
export type ReadingTheme = "auto" | "light" | "sepia" | "dark" | "true-black";
export const ASSISTANT_WPM_MIN = 100;
export const ASSISTANT_WPM_MAX = 600;
export const ASSISTANT_WPM_STEP = 10;

export function clampAssistantWpm(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return 230;
  const stepped = Math.round(n / ASSISTANT_WPM_STEP) * ASSISTANT_WPM_STEP;
  return Math.min(ASSISTANT_WPM_MAX, Math.max(ASSISTANT_WPM_MIN, stepped));
}
export type LightPalette = "paper" | "snow" | "sepia" | "sage";
export type DarkPalette = "charcoal" | "midnight" | "oled" | "mocha";

/** Full colour themes. Swatches are used for the previews in Settings. */
export const LIGHT_PALETTES: { id: LightPalette; label: string; bg: string; surface: string; fg: string; border: string }[] = [
  { id: "paper", label: "Paper", bg: "#f7f5f0", surface: "#ffffff", fg: "#1f1d1a", border: "#e5e0d6" },
  { id: "snow", label: "Snow", bg: "#f6f7f9", surface: "#ffffff", fg: "#17191c", border: "#e2e5ea" },
  { id: "sepia", label: "Sepia", bg: "#f3ead8", surface: "#faf4e8", fg: "#3b2f22", border: "#dfd2b8" },
  { id: "sage", label: "Sage", bg: "#eef2ec", surface: "#fbfcfa", fg: "#1e261f", border: "#d7e0d3" },
];
export const DARK_PALETTES: { id: DarkPalette; label: string; bg: string; surface: string; fg: string; border: string }[] = [
  { id: "charcoal", label: "Charcoal", bg: "#151517", surface: "#1e1e22", fg: "#ebe8e2", border: "#2b2b31" },
  { id: "midnight", label: "Midnight", bg: "#0f1420", surface: "#172031", fg: "#e3e8f2", border: "#243049" },
  { id: "oled", label: "True black", bg: "#000000", surface: "#0e0e0f", fg: "#e8e6e1", border: "#1f1f22" },
  { id: "mocha", label: "Mocha", bg: "#1c1714", surface: "#27201b", fg: "#ece2d6", border: "#3a3029" },
];

export interface Settings {
  "appearance.theme": ThemeMode;
  "appearance.direction": LayoutDirectionPreference;
  "appearance.accent": Accent;
  "appearance.density": "comfortable" | "compact";
  "appearance.uiFont": "inter" | "system";
  "appearance.textSize": UiTextSize;
  "appearance.lightPalette": LightPalette;
  "appearance.darkPalette": DarkPalette;
  "comfort.enabled": boolean;
  "comfort.warmth": number; // 0..100
  "comfort.dim": number; // 0..60
  "comfort.schedule": "manual" | "scheduled";
  "comfort.from": string; // "HH:MM"
  "comfort.to": string;
  "reading.sideTrim": Record<string, number>;
  "reading.pdfZoom": "fit-width" | "fit-page" | number;
  "reading.pdfLayout": "continuous" | "single";
  "reading.pdfSpread": boolean;
  "reading.pdfCoverPage": boolean;
  "reading.pdfRightToLeft": boolean;
  "reading.pdfDarkInvert": boolean;
  "reading.pdfDarkMode": "invert" | "smart";
  "reading.font": "literata" | "serif" | "sans" | "publisher";
  "reading.fontSize": number; // percent
  "reading.lineHeight": number;
  "reading.align": "left" | "justify";
  "reading.width": ReadingWidth;
  "reading.theme": ReadingTheme;
  "reading.epubFlow": "paginated" | "scrolled";
  "reading.comicFit": "width" | "height" | "both";
  "reading.comicSpread": boolean;
  "reading.pptxLayout": "single" | "scroll";
  "reading.pageTurn": "slide" | "fade" | "none";
  "reading.autoHideChrome": boolean;
  "reading.keepScreenOn": boolean;
  "reading.volumeKeys": boolean;
  /** Custom highlight colours from the colour wheel, most recent first. */
  "reading.customHighlightColors": string[];
  "readAloud.rate": 0.75 | 1 | 1.25 | 1.5 | 2;
  /** Voice IDs selected by primary language code. */
  "readAloud.voices": Record<string, string>;
  "assistant.enabled": boolean;
  "assistant.wpm": number;
  "library.folder": string | null;
  "library.copyOnImport": boolean;
  "library.extractText": boolean;
  /** Languages last used for OCR. */
  "ocr.languages": string[];
  /** Translation languages the reader picked, per document id. */
  "translate.books": Record<string, { from: string; to: string }>;
  /** The last target language, the default when translating from English. */
  "translate.lastTo": string;
  "library.queue": string[];
  "library.view": "grid" | "list" | "shelf";
  "library.layout": "grid" | "list";
  "library.sort": string;
  /** Library tab: "all" or a shelf from SHELVES. */
  "library.shelf": string;
  "dashboard.sections": Record<"continue" | "queue" | "recent" | "collections" | "activity" | "stats", boolean>;
  shortcuts: Record<string, string>;
  "profile.name": string;
  "app.checkUpdates": boolean;
  /** Optional guided tour: "new" until the user takes or skips it. */
  "app.tourState": "new" | "skipped" | "done";
  "app.readerTourSeen": boolean;
  /** The version whose What's new window was last handled; "" before the first one. */
  lastBackupAt: number;
  "app.lastSeenVersion": string;
  /** The phone's Sync with computer card on Home was dismissed. */
  "sync.cardHidden": boolean;
}

export const DEFAULT_SHORTCUTS: Record<string, string> = {
  search: "Ctrl+K",
  import: "Ctrl+O",
  toggleSidebar: "Ctrl+B",
  toggleTheme: "Ctrl+Shift+L",
  toggleEyeComfort: "Ctrl+Shift+E",
  readerLeftPanel: "Ctrl+[",
  readerRightPanel: "Ctrl+]",
  readerFind: "Ctrl+F",
  readerBookmark: "Ctrl+D",
  readerFullscreen: "F11",
  zoomIn: "Ctrl+=",
  zoomOut: "Ctrl+-",
};

export const DEFAULT_SETTINGS: Settings = {
  "appearance.theme": "system",
  "appearance.direction": "ltr",
  "appearance.accent": "ember",
  "appearance.density": "comfortable",
  "appearance.uiFont": "inter",
  "appearance.textSize": "default",
  "appearance.lightPalette": "paper",
  "appearance.darkPalette": "charcoal",
  "comfort.enabled": false,
  "comfort.warmth": 45,
  "comfort.dim": 0,
  "comfort.schedule": "manual",
  "comfort.from": "21:00",
  "comfort.to": "07:00",
  "reading.sideTrim": {},
  "reading.pdfZoom": "fit-width",
  "reading.pdfLayout": "continuous",
  "reading.pdfSpread": false,
  "reading.pdfCoverPage": true,
  "reading.pdfRightToLeft": false,
  "reading.pdfDarkInvert": false,
  "reading.pdfDarkMode": "invert",
  "reading.font": "literata",
  "reading.fontSize": 100,
  "reading.lineHeight": 1.65,
  "reading.align": "left",
  "reading.width": "medium",
  "reading.theme": "auto",
  "reading.epubFlow": "paginated",
  "reading.comicFit": "height",
  "reading.comicSpread": false,
  "reading.pptxLayout": "single",
  "reading.pageTurn": "slide",
  "reading.autoHideChrome": false,
  "reading.keepScreenOn": isMobile(),
  "reading.volumeKeys": false,
  "reading.customHighlightColors": [],
  "readAloud.rate": 1,
  "readAloud.voices": {},
  "assistant.enabled": true,
  "assistant.wpm": 230,
  "library.folder": null,
  "library.copyOnImport": false,
  "library.extractText": true,
  "ocr.languages": ["eng"],
  "translate.books": {},
  "translate.lastTo": "de",
  "library.queue": [],
  "library.view": "grid",
  "library.layout": "grid",
  "library.sort": "added",
  "library.shelf": "all",
  "dashboard.sections": { continue: true, queue: true, recent: true, collections: true, activity: true, stats: true },
  shortcuts: DEFAULT_SHORTCUTS,
  "profile.name": "",
  "app.checkUpdates": true,
  "app.tourState": "new",
  "app.readerTourSeen": false,
  lastBackupAt: 0,
  "sync.cardHidden": false,
  "app.lastSeenVersion": "",
};

interface SettingsState {
  values: Settings;
  direction: LayoutDirection;
  loaded: boolean;
  load: () => Promise<void>;
  reloadQueue: () => Promise<void>;
  set: <K extends keyof Settings>(key: K, value: Settings[K]) => void;
  refreshDirection: () => void;
}

function cachedLayoutDirection(): LayoutDirectionPreference {
  try {
    return normalizeLayoutDirection(localStorage.getItem("bookshelf.direction"));
  } catch {
    return "auto";
  }
}

function browserLayoutDirection(preference: LayoutDirectionPreference): LayoutDirection {
  return resolveLayoutDirection(preference, typeof navigator === "undefined" ? undefined : navigator.languages?.[0]);
}

function applyLayoutDirection(preference: LayoutDirectionPreference): LayoutDirection {
  const direction = browserLayoutDirection(preference);
  document.documentElement.dir = direction;
  return direction;
}

const initialDirection = cachedLayoutDirection();

export const useSettings = create<SettingsState>((set, get) => ({
  values: { ...DEFAULT_SETTINGS, "appearance.direction": initialDirection },
  direction: browserLayoutDirection(initialDirection),
  loaded: false,
  load: async () => {
    try {
      const { "reading.margins": oldMargins, ...stored } = await api.getSettings();
      const values = { ...DEFAULT_SETTINGS, ...(stored as Partial<Settings>) };
      // The engine choice was removed; an old stored value is ignored.
      delete (values as Record<string, unknown>)["ocr.engine"];
      values["appearance.direction"] = normalizeLayoutDirection(stored["appearance.direction"]);
      values["appearance.textSize"] = normalizeUiTextSize(stored["appearance.textSize"]);
      values["assistant.enabled"] = typeof stored["assistant.enabled"] === "boolean" ? stored["assistant.enabled"] : true;
      values["assistant.wpm"] = clampAssistantWpm(stored["assistant.wpm"]);
      const width = migrateReadingWidth(stored["reading.width"], oldMargins);
      values["reading.width"] = width ?? DEFAULT_SETTINGS["reading.width"];
      if (width && width !== stored["reading.width"]) {
        await api.setSetting("reading.width", width).catch((e) => console.warn("Could not migrate reading width", e));
      }
      if (!["grid", "list", "shelf"].includes(values["library.view"])) values["library.view"] = "grid";
      const view = values["library.view"];
      values["library.layout"] = view === "shelf" ? (stored["library.layout"] === "list" ? "list" : "grid") : view;
      const queue = stored["library.queue"];
      values["library.queue"] = Array.isArray(queue) ? [...new Set(queue.filter((id): id is string => typeof id === "string"))] : [];
      if (!Number.isFinite(values.lastBackupAt) || values.lastBackupAt > Date.now() || values.lastBackupAt < 0) values.lastBackupAt = 0;
      values.shortcuts = { ...DEFAULT_SHORTCUTS, ...(values.shortcuts ?? {}) };
      values["dashboard.sections"] = { ...DEFAULT_SETTINGS["dashboard.sections"], ...(values["dashboard.sections"] ?? {}) };
      set({ values, direction: applyAppearance(values), loaded: true });
    } catch {
      set({ direction: applyAppearance(get().values), loaded: true });
    }
  },
  reloadQueue: async () => {
    try {
      const stored = await api.getSettings();
      const raw = stored["library.queue"];
      const queue = Array.isArray(raw) ? [...new Set(raw.filter((id): id is string => typeof id === "string"))] : [];
      set((state) => ({ values: { ...state.values, "library.queue": queue } }));
    } catch {
      /* ignore */
    }
  },
  set: (key, value) => {
    const values = { ...get().values, [key]: value };
    const direction = key.startsWith("appearance.") ? applyAppearance(values) : get().direction;
    set({ values, direction });
    api.setSetting(key, value).catch(() => {});
  },
  refreshDirection: () => set({ direction: applyLayoutDirection(get().values["appearance.direction"]) }),
}));

export function useSetting<K extends keyof Settings>(key: K): Settings[K] {
  return useSettings((s) => s.values[key]);
}

let mediaListener: ((e: MediaQueryListEvent) => void) | null = null;

export function applyAppearance(v: Settings) {
  const root = document.documentElement;
  const direction = applyLayoutDirection(v["appearance.direction"]);
  const mq = window.matchMedia("(prefers-color-scheme: dark)");
  const apply = () => {
    const dark = v["appearance.theme"] === "dark" || (v["appearance.theme"] === "system" && mq.matches);
    root.classList.toggle("dark", dark);
    root.dataset.palette = dark ? v["appearance.darkPalette"] : v["appearance.lightPalette"];
  };
  apply();
  if (mediaListener) mq.removeEventListener("change", mediaListener);
  mediaListener = apply;
  mq.addEventListener("change", mediaListener);
  root.dataset.accent = v["appearance.accent"];
  root.dataset.density = v["appearance.density"];
  root.style.setProperty("--font-sans", v["appearance.uiFont"] === "system" ? "system-ui, 'Segoe UI', sans-serif" : "");
  root.style.setProperty("--ui-text-scale", String(UI_TEXT_SIZE_SCALE[v["appearance.textSize"]]));
  try {
    localStorage.setItem("bookshelf.direction", v["appearance.direction"]);
    localStorage.setItem("bookshelf.theme", v["appearance.theme"]);
    localStorage.setItem("bookshelf.accent", v["appearance.accent"]);
    localStorage.setItem("bookshelf.palettes", JSON.stringify([v["appearance.lightPalette"], v["appearance.darkPalette"]]));
  } catch {
    /* storage unavailable */
  }
  return direction;
}

export function isDarkActive() {
  return document.documentElement.classList.contains("dark");
}
