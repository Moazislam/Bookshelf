export type SettingsSection = "appearance" | "reading" | "library" | "devices" | "data" | "shortcuts" | "updates" | "help";

export type SearchSetting = {
  id: string;
  section: SettingsSection;
  label: string;
  keywords: string;
  description?: string;
};

export function searchSetting(section: SettingsSection, id: string, label: string, keywords: string, description?: string): SearchSetting {
  return { id, section, label, keywords, description };
}

export const SETTINGS_SEARCH = {
  theme: searchSetting("appearance", "theme", "Theme", "light dark system colour color mode", "Follow your system or pick one."),
  direction: searchSetting(
    "appearance",
    "layout-direction",
    "Layout direction",
    "interface ltr rtl auto left to right right to left mirror Arabic Hebrew Persian Urdu Pashto Sindhi Sorani Uyghur Dhivehi Yiddish",
    "Follow your system language or choose a direction.",
  ),
  lightPalette: searchSetting(
    "appearance",
    "light-palette",
    "Light theme",
    "palette colour color daylight",
    "Used in Light mode, and in System mode during the day.",
  ),
  darkPalette: searchSetting(
    "appearance",
    "dark-palette",
    "Dark theme",
    "palette colour color night",
    "Used in Dark mode, and in System mode at night.",
  ),
  accent: searchSetting("appearance", "accent", "Accent colour", "color swatch ember ink moss plum slate"),
  density: searchSetting("appearance", "density", "Interface density", "compact comfortable spacing"),
  uiFont: searchSetting("appearance", "ui-font", "Interface font", "typeface ui system inter"),
  textSize: searchSetting(
    "appearance",
    "text-size",
    "Text size",
    "app interface ui font scale larger smaller",
    "Changes the size of app text. Zoom changes book pages only. The interface stays at this size.",
  ),
  name: searchSetting(
    "appearance",
    "name",
    "Your name",
    "profile username personalization",
    "Used for the dashboard greeting. Stays on this computer.",
  ),
  eyeComfort: searchSetting(
    "appearance",
    "eye-comfort",
    "Eye comfort",
    "night light blue light warmer colours warmth dim screen brightness turn on automatically schedule time",
    "Warmer colours, less blue light",
  ),
  pageTurn: searchSetting(
    "reading",
    "page-turn",
    "Page turn animation",
    "motion transition slide fade",
    "Applies to paginated reading layouts.",
  ),
  autoHideChrome: searchSetting(
    "reading",
    "auto-hide-controls",
    "Auto-hide reader controls",
    "toolbar immersive header footer",
    "On desktop, hide the header and footer after three seconds. Move to the top or bottom edge to show them.",
  ),
  keepScreenOn: searchSetting(
    "reading",
    "keep-screen-on",
    "Keep screen on",
    "android sleep wake lock",
    "Keep the display awake while a book is open.",
  ),
  volumeKeys: searchSetting(
    "reading",
    "volume-keys",
    "Volume buttons turn pages",
    "android hardware paging keys",
    "Use volume down for next and volume up for previous.",
  ),
  assistantEnabled: searchSetting(
    "reading",
    "assistant-enabled",
    "Built-in assistant",
    "assistant ask summarize summary recap rules deterministic offline english calculator inspect",
    "Offline deterministic rules, extractive summaries and reading calculators. English-only, no downloads.",
  ),
  assistantWpm: searchSetting(
    "reading",
    "assistant-wpm",
    "Default reading speed",
    "assistant wpm words per minute pace time left estimate calculator",
    "Used for reading-time estimates before BookShelf measures your pace for a book.",
  ),
  pdfZoom: searchSetting("reading", "pdf-zoom", "Default zoom", "pdf magnification fit width fit page"),
  pdfLayout: searchSetting("reading", "pdf-layout", "Page layout", "pdf continuous scroll single page"),
  pdfDark: searchSetting(
    "reading",
    "pdf-dark",
    "Dark pages in dark mode",
    "pdf invert negative",
    "Inverts page colours for comfortable night reading.",
  ),
  pdfSpread: searchSetting("reading", "pdf-spread", "Two-page spread", "pdf double facing pages"),
  pdfCover: searchSetting("reading", "pdf-cover", "Cover page on its own", "pdf first page single spread"),
  pdfRtl: searchSetting("reading", "pdf-right-to-left", "Right-to-left spreads", "pdf rtl manga direction"),
  readingTheme: searchSetting("reading", "reading-theme", "Reading theme", "book sepia dark palette colour color"),
  readingFont: searchSetting("reading", "reading-font", "Font", "reading book typeface literata serif sans inter publisher"),
  readingSize: searchSetting("reading", "reading-size", "Font size", "reading book typography text scale larger smaller"),
  lineSpacing: searchSetting("reading", "line-spacing", "Line spacing", "reading line height leading typography"),
  lineLength: searchSetting("reading", "line-length", "Line length", "reading width margins characters typography"),
  alignment: searchSetting("reading", "alignment", "Text alignment", "reading justify left typography"),
  epubLayout: searchSetting("reading", "epub-layout", "EPUB layout", "page turn continuous scroll pagination flow"),
  storage: searchSetting(
    "library",
    "storage",
    "Storage",
    "internal location import files",
    "Imported books are copied into BookShelf's own storage on this device. The originals are never modified.",
  ),
  libraryFolder: searchSetting(
    "library",
    "library-folder",
    "Library folder",
    "storage path directory location choose",
    "Not set — documents stay where you imported them from.",
  ),
  copyOnImport: searchSetting(
    "library",
    "copy-on-import",
    "Copy files into the library folder on import",
    "managed storage duplicate",
    "Keeps a managed copy; originals are never modified or moved.",
  ),
  indexPdf: searchSetting(
    "library",
    "index-pdf",
    "Index PDF text for search",
    "extract indexing background",
    "Extracts text in the background after import so PDFs are fully searchable.",
  ),
  ocrModels: searchSetting(
    "library",
    "ocr-models",
    "Text recognition model packs",
    "ocr scanned language delete paddle",
    "Download model packs from the text recognition dialog for a scanned book.",
  ),
  duplicates: searchSetting(
    "library",
    "duplicates",
    "Duplicate handling",
    "reimport relink checksum",
    "Files are identified by content. Re-importing a file you already have is skipped; if the original was moved, the document is relinked to the new location.",
  ),
  missingFiles: searchSetting(
    "library",
    "missing-files",
    "Find moved or deleted files",
    "missing locate relink check now",
    "Checks every document's file is still where BookShelf expects it.",
  ),
  pendingPdf: searchSetting(
    "library",
    "pending-pdf",
    "PDFs not fully processed",
    "index extract process now",
    "Metadata or search text is still missing.",
  ),
  syncEnabled: searchSetting(
    "devices",
    "sync-enabled",
    "Sync with my other devices",
    "devices sync wi-fi wifi local network pair phone computer transfer",
    "Keep your books' details, progress, highlights, notes, tags and collections in step on the same Wi-Fi, with no account or server.",
  ),
  syncDeviceName: searchSetting(
    "devices",
    "sync-device-name",
    "This device",
    "device name rename sync",
    "Shown to your other devices when syncing.",
  ),
  syncDevices: searchSetting(
    "devices",
    "sync-devices",
    "Paired devices",
    "sync add device pair remove wi-fi wifi",
    "Both apps must be open and on the same Wi-Fi.",
  ),
  backup: searchSetting(
    "data",
    "backup",
    "Back up library",
    "backup archive zip save export",
    "Saves your database (metadata, collections, tags, highlights, notes, bookmarks, progress, history) and covers into one .zip. Document files themselves are not included.",
  ),
  restore: searchSetting(
    "data",
    "restore",
    "Restore from backup",
    "import archive zip recover",
    "Replaces your current library data. A safety copy of the current database is kept next to it.",
  ),
  exportNotes: searchSetting("data", "export-notes", "Export all notes", "download annotations", "One Markdown file with every note."),
  exportHighlights: searchSetting(
    "data",
    "export-highlights",
    "Export all highlights",
    "download annotations colours colors",
    "Markdown grouped by document, or JSON for other tools.",
  ),
  maintenance: searchSetting(
    "data",
    "maintenance",
    "Optimise database",
    "optimize vacuum repair clean up maintenance integrity",
    "Checks integrity, compacts the database, optimises search indexes and removes unused cover images.",
  ),
  dataFolder: searchSetting("data", "data-folder", "Data folder", "storage database covers schema directory path"),
  resetShortcuts: searchSetting(
    "shortcuts",
    "reset-shortcuts",
    "Reset to defaults",
    "keyboard shortcuts keys bindings reset",
    "In the reader, ← → / Page Up / Page Down turn pages and Esc closes popups.",
  ),
  autoUpdate: searchSetting("updates", "auto-update", "Automatically check for updates", "release upgrade check background"),
  version: searchSetting("updates", "version", "Current version", "update release build installed whats new changelog release notes"),
  checkUpdates: searchSetting("updates", "check-updates", "Check for updates", "new release install update restart what's new upgrade"),
  libraryTour: searchSetting(
    "help",
    "library-tour",
    "Show the tour again",
    "tutorial onboarding replay help",
    "A short walkthrough of the library.",
  ),
  readerTour: searchSetting(
    "help",
    "reader-tour",
    "Show the reader tour again",
    "tutorial onboarding replay help",
    "Plays the next time you open a book.",
  ),
  feedback: searchSetting(
    "help",
    "feedback",
    "Send feedback",
    "contact email bug report idea suggestion problem support developer",
    "Opens your email app with a message to the developer. Nothing is sent automatically.",
  ),
};

function normalize(text: string) {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

export function settingsSearchTerms(query: string) {
  return normalize(query).trim().split(/\s+/).filter(Boolean);
}

export function matchesSetting(setting: SearchSetting, terms: readonly string[], visibleText: readonly (string | undefined)[] = []) {
  if (!terms.length) return true;
  const text = normalize([setting.label, setting.description, setting.keywords, ...visibleText].join(" "));
  return terms.every((term) => text.includes(term));
}
