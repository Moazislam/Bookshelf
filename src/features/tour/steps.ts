/** Tour content and the pure geometry/filtering helpers. No DOM or store access here, so it stays unit-testable. */

export type TourKind = "library" | "reader";

export interface TourContext {
  mobile: boolean;
  /** Modifier key label: "Ctrl" or "⌘". */
  mod: string;
  /** Format of the open book (reader tour only). */
  format?: string;
}

export interface TourStep {
  id: string;
  /** `data-tour` values to try in order (desktop control first, phone fallback). Omit for a centred card. */
  targets?: string[];
  title: string;
  body: string | ((ctx: TourContext) => string);
  /** Extra condition, e.g. PDF only. */
  when?: (ctx: TourContext) => boolean;
}

export const LIBRARY_STEPS: TourStep[] = [
  {
    id: "add",
    targets: ["add"],
    title: "Add your books",
    body: (c) =>
      c.mobile
        ? "Tap Add books to pick files from your phone. You can also choose Open with → BookShelf from any file manager."
        : "Use Add books, or just drag files and folders anywhere into the window.",
  },
  {
    id: "library",
    targets: ["nav-library"],
    title: "Your library",
    body: "Every book lives here with its cover. Sort and filter the shelf, and group titles into collections.",
  },
  {
    id: "search",
    targets: ["search"],
    title: "Search everything",
    body: (c) => `Find books, notes and highlights, even text inside documents${c.mobile ? "" : ` (${c.mod}+K)`}.`,
  },
  {
    id: "notes",
    targets: ["nav-notes"],
    title: "Notes and highlights",
    body: "Everything you highlight or jot down while reading is collected here, ready to search or export.",
  },
  {
    id: "formats",
    title: "Supported formats",
    body: "PDF, EPUB, CBZ comics, Word (.docx), PowerPoint (.pptx), and Markdown or plain text.",
  },
  {
    id: "settings",
    targets: ["settings", "more"],
    title: "Make it yours",
    body: (c) => `Settings has themes, reading fonts and OCR languages${c.mobile ? ". Find it under More." : "."}`,
  },
];

export const READER_STEPS: TourStep[] = [
  {
    id: "contents",
    targets: ["reader-contents", "reader-controls"],
    title: "Contents and navigation",
    body: (c) =>
      c.mobile ? "Open this menu for the contents, bookmarks and search." : "Jump around with the table of contents, bookmarks and search.",
  },
  {
    id: "display",
    targets: ["reader-display", "reader-controls"],
    title: "Display settings",
    body: "Change the font, size, spacing and reading theme until it feels right.",
  },
  {
    id: "select",
    targets: ["reader-surface"],
    title: "Highlight and annotate",
    body: "Select any text to highlight it or add a note. Your marks collect under Notes.",
  },
  {
    id: "zoom",
    targets: ["reader-zoom", "reader-surface"],
    title: "Zoom",
    body: (c) => (c.mobile ? "Pinch to zoom in on a page." : `Pinch or ${c.mod}+scroll to zoom, and ${c.mod}+0 to fit the page width.`),
    when: (c) => c.format === "pdf",
  },
];

export const STEPS: Record<TourKind, TourStep[]> = { library: LIBRARY_STEPS, reader: READER_STEPS };

export function stepBody(step: TourStep, ctx: TourContext): string {
  return typeof step.body === "function" ? step.body(ctx) : step.body;
}

/** Keeps the steps that apply and whose target is on screen, so desktop and phone layouts both work. */
export function filterSteps(steps: TourStep[], ctx: TourContext, isPresent: (targets: string[]) => boolean): TourStep[] {
  return steps.filter((s) => (s.when?.(ctx) ?? true) && (!s.targets || isPresent(s.targets)));
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
export type Side = "bottom" | "top" | "right" | "left" | "center";

/**
 * Places the card beside the target, flipping to another side when the preferred one would leave the viewport.
 * With no target, or when no side has room (a huge target), the card is centred or pinned inside the viewport.
 */
export function placeCard(
  target: Rect | null,
  card: { w: number; h: number },
  view: { w: number; h: number },
  { gap = 14, margin = 12 }: { gap?: number; margin?: number } = {},
): { x: number; y: number; side: Side } {
  const clampX = (x: number) => Math.max(margin, Math.min(x, view.w - card.w - margin));
  const clampY = (y: number) => Math.max(margin, Math.min(y, view.h - card.h - margin));
  if (!target) return { x: clampX((view.w - card.w) / 2), y: clampY((view.h - card.h) / 2), side: "center" };
  const cx = target.x + target.w / 2;
  const cy = target.y + target.h / 2;
  const options: { side: Side; x: number; y: number; fits: boolean }[] = [
    {
      side: "bottom",
      x: clampX(cx - card.w / 2),
      y: target.y + target.h + gap,
      fits: target.y + target.h + gap + card.h + margin <= view.h,
    },
    { side: "top", x: clampX(cx - card.w / 2), y: target.y - gap - card.h, fits: target.y - gap - card.h >= margin },
    {
      side: "right",
      x: target.x + target.w + gap,
      y: clampY(cy - card.h / 2),
      fits: target.x + target.w + gap + card.w + margin <= view.w,
    },
    { side: "left", x: target.x - gap - card.w, y: clampY(cy - card.h / 2), fits: target.x - gap - card.w >= margin },
  ];
  const fit = options.find((o) => o.fits);
  if (fit) return { x: fit.x, y: fit.y, side: fit.side };
  // Nothing fits (the target fills the screen): float over its lower edge.
  return { x: clampX(cx - card.w / 2), y: clampY(view.h - card.h - margin), side: "center" };
}
