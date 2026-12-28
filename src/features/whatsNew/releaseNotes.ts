import { compareVersions } from "@/services/updates";

export interface ReleaseHighlight {
  title: string;
  body: string;
}

export interface ReleaseNotes {
  version: string;
  highlights: ReleaseHighlight[];
  /** A short line shown under this release's notes, only while it is the newest one in the window. */
  dedication?: string;
}

/** Shipped with the app, newest first. Add an entry for every release that users should hear about. */
export const RELEASE_NOTES: ReleaseNotes[] = [
  {
    version: "0.9.0",
    highlights: [
      {
        title: "Bookshelf view",
        body: "Switch My Library from Default to Bookshelf to see your books as spines on wooden shelves. Pick one to turn it to its cover.",
      },
      {
        title: "Finish a book, start the next",
        body: "A Finished card appears at the end of a book and offers the next one in your reading queue.",
      },
      {
        title: "Drag the queue on a phone",
        body: "Hold a row by its handle to reorder your reading queue by touch. Undo and the row menu still work.",
      },
      {
        title: "A year of reading",
        body: "Choose Year in Statistics to see one square per day on wider screens. Phones keep the bars.",
      },
      {
        title: "New phone navigation",
        body: "The tabs now float in a dock, with More beside them.",
      },
      {
        title: "Quicker, smoother motion",
        body: "Page turns, switches and menus respond faster, and page turns do less work on every frame.",
      },
      {
        title: "More accurate EPUB progress",
        body: "An EPUB now reaches 100% only on its last page.",
      },
    ],
  },
  {
    version: "0.8.0",
    highlights: [
      {
        title: "Text recognition offline",
        body: "Scanned PDFs in English and Chinese can be made searchable without a download. Other scripts download once, about 8 MB each, in Settings > Library.",
      },
      {
        title: "Reading queue",
        body: "Line up the books you want to read next on Home. Drag to reorder on desktop, or use the row menu on a phone.",
      },
      {
        title: "Smoother PDFs",
        body: "Pages render sharper while you scroll, mixed page sizes fit the screen, and your place is kept when you resize the window.",
      },
      {
        title: "A more consistent look",
        body: "Checkboxes, sections and dialogs now share the app's theme across every screen.",
      },
      {
        title: "Library tools",
        body: "Preview a restore, review failed imports in Activity and import highlights from JSON. Try side trimming in PDF display settings.",
      },
      {
        title: "Protect your library",
        body: "Android backups are off. Save a ZIP in Settings > Data & backup and keep the original books separately.",
      },
      { title: "Page zoom", body: "Zoom changes the book only. Adjust app text in Settings > Appearance." },
      { title: "Reading tools", body: "Select text to translate or look up words. Use the reader menu to read aloud." },
    ],
  },
  {
    version: "0.7.0",
    highlights: [
      {
        title: "Library tools",
        body: "Preview a restore, review failed imports in Activity and import highlights from JSON. Try side trimming in PDF display settings.",
      },
      {
        title: "Protect your library",
        body: "Android backups are off. Save a ZIP in Settings > Data & backup and keep the original books separately.",
      },
      { title: "Page zoom", body: "Zoom changes the book only. Adjust app text in Settings > Appearance." },
      { title: "Reading tools", body: "Select text to translate or look up words. Use the reader menu to read aloud." },
      {
        title: "Add books on Android",
        body: "On Home and My Library, tap the floating + button to add more books. It shrinks as you scroll down and expands as you scroll up.",
      },
      {
        title: "Find your highlights",
        body: "Search passages, comments and book titles in one place. Filter by book and colour together.",
      },
      {
        title: "Explore your reading time",
        body: "Choose 7, 30, 90 or 365 days and tap a bar to see reading time and pages. Short sessions now show seconds.",
      },
      {
        title: "More room on small screens",
        body: "Collection names have more space. Menus and dialogs use themed sheets, and library search is an icon outside Home and My Library.",
      },
      {
        title: "Smoother reading on Android",
        body: "The selection toolbar clears when you open Define or Translate. Pinch to zoom a PDF without magnifying the controls.",
      },
    ],
  },
  {
    version: "0.6.0",
    highlights: [
      {
        title: "Send feedback",
        body: "Settings > Help > Send feedback writes an email to the developer for you. Nothing is sent until you press Send in your email app.",
      },
    ],
    dedication: "For Nada — in a world full of stories, yours will always be my favorite.\nMay you ever find comfort here.",
  },
  {
    version: "0.5.0",
    highlights: [
      {
        title: "A new Home",
        body: "Your current book gets a large card with the time left. This week's pages, finished books and highlights are compared with last week.",
      },
      {
        title: "Settings for one book",
        body: "Change the font, size, spacing or theme for just this book, or for all books. Choose Narrow, Medium or Wide lines.",
      },
      { title: "True black theme", body: "A pure black reading theme for phones at night. Auto now follows your app colours." },
      {
        title: 'Undo instead of "Are you sure?"',
        body: "Deleted highlights, notes and bookmarks, and books removed from your library or a collection, come back with Undo.",
      },
      { title: "Search in Settings", body: "Find any setting by typing. You can also make the app's text larger." },
      { title: "Right-to-left layout", body: "Arabic, Urdu and Persian readers can mirror the layout in Settings > Appearance." },
    ],
  },
  {
    version: "0.4.0",
    highlights: [
      { title: "Word and PowerPoint", body: "Open .docx and .pptx files alongside your books." },
      {
        title: "Translate and define, offline",
        body: "Download English, German, French and Arabic in Settings > Languages, then select text to translate it or look up a word.",
      },
      { title: "Read aloud", body: "Listen to your books on Windows and Android, with the sentence kept in view." },
      {
        title: "Better text recognition",
        body: "Scanned PDFs get faster, more accurate OCR. Their text can be selected, highlighted and found.",
      },
      { title: "PDF upgrades", body: "Smooth zoom, links, comments, two-page spreads, rotation, presentation mode and printing." },
      { title: "Updates inside the app", body: "Install new versions from BookShelf itself on Windows, macOS and Android." },
    ],
  },
];

function isVersion(value: string) {
  try {
    compareVersions(value, value);
    return true;
  } catch {
    return false;
  }
}

/**
 * Which release notes to show at startup.
 * - Same version, a downgrade or a fresh install (no library yet): nothing.
 * - Upgrading from a version before this window existed (nothing recorded, but a library exists): this version's notes.
 * - Otherwise: every release after the last one seen, up to this one, newest first.
 */
export function notesToShow(lastSeen: string, current: string, documentCount: number, notes = RELEASE_NOTES): ReleaseNotes[] {
  if (!isVersion(current)) return [];
  const upTo = notes.filter((n) => compareVersions(n.version, current) <= 0);
  if (!lastSeen || !isVersion(lastSeen)) return documentCount > 0 ? upTo.filter((n) => n.version === current) : [];
  return upTo.filter((n) => compareVersions(n.version, lastSeen) > 0);
}

/** Notes for the Settings button: everything up to the running version. */
export function notesUpTo(current: string | null, notes = RELEASE_NOTES): ReleaseNotes[] {
  if (!current || !isVersion(current)) return notes;
  return notes.filter((n) => compareVersions(n.version, current) <= 0);
}
