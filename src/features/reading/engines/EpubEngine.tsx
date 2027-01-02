import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import ePub, { EpubCFI, type Book, type Rendition, type Contents } from "epubjs";
import { usePhoneLayout } from "@/components/ui/Sheet";
import { api, fileUrl } from "@/services/api";
import { useReader, swatchOf, type PendingSelection, type ReaderReadAloud, type TocItem } from "../store";
import { endPositionSettling } from "../position";
import { useSettings } from "@/stores/settings";
import { EngineError, EngineLoading, readingTextStyle, useReadingPalette, useTypography } from "./common";
import type { Document } from "@/types";
import {
  createDomReadAloudPage,
  readAloudRangeIsVisible,
  readAloudSelection,
  useReadAloudHighlight,
  waitForReadAloudElement,
} from "./readAloudSource";
import { readingFontFaceCss, type ReaderFrameDoubleClick } from "./readerFrame";
import { readingLanguage } from "./readingLanguage";
import { settleOnCfi } from "./epubPosition";
import { createPageSlide } from "./epubSlide";

interface NavItem {
  href: string;
  label: string;
  subitems?: NavItem[];
}

const spineLength = (b: Book) => Math.max(1, (b.spine as unknown as { spineItems?: unknown[] }).spineItems?.length ?? 1);

function flattenToc(items: NavItem[]): TocItem[] {
  return items.map((i) => ({ label: i.label.trim(), locator: i.href, children: flattenToc(i.subitems ?? []) }));
}

function renditionContents(rendition: Rendition) {
  // epub.js returns the displayed views' contents as an array.
  return rendition.getContents() as unknown as Contents[];
}

// epub.js owns the column widths. Capping prose within each column keeps spreads and CFIs intact.
const chapterCss = `
  ::selection { background: color-mix(in srgb, var(--bookshelf-link) 35%, transparent); }
  img, svg { max-width: 100%; height: auto; }
  body[data-bookshelf-font] { font-family: var(--bookshelf-font) !important; }
  body[data-bookshelf-reflow] :is(p, h1, h2, h3, h4, h5, h6, blockquote, ul, ol, dl),
  body[data-bookshelf-reflow] > :is(main, article, section, div) {
    max-inline-size: var(--bookshelf-line-length);
    margin-inline: auto;
  }
  body[data-bookshelf-reflow] :is(pre, code) { hyphens: none !important; }
  /* Paged books turn with a sideways swipe: keep it from the browser's own back gesture. */
  html[data-bookshelf-paged] { touch-action: pan-y pinch-zoom; overscroll-behavior: none; }
`;

function styleChapter(
  contents: Contents,
  style: ReturnType<typeof readingTextStyle>,
  bg: string,
  fg: string,
  link: string,
  hyphenate: boolean,
) {
  const body = contents.document.body;
  contents.document.documentElement.style.backgroundColor = bg;
  body.style.setProperty("background-color", bg, "important");
  body.style.setProperty("color", fg, "important");
  body.style.setProperty("--bookshelf-link", link);
  if (!body.hasAttribute("data-bookshelf-reflow")) return;
  body.toggleAttribute("data-bookshelf-font", Boolean(style.fontFamily));
  for (const [property, value] of Object.entries({
    "--bookshelf-line-length": style.maxWidth,
    "--bookshelf-font": style.fontFamily,
    "font-size": `${style.fontSize}px`,
    "line-height": style.lineHeight,
    "text-align": style.textAlign,
    hyphens: hyphenate ? "auto" : "manual",
  })) {
    if (value === undefined) body.style.removeProperty(property);
    else body.style.setProperty(property, String(value), "important");
  }
}

function revealEpubRange(rendition: Rendition, contents: Contents, viewport: HTMLElement, range: Range) {
  if (readAloudRangeIsVisible(range, viewport)) return;
  const start = range.cloneRange();
  start.collapse(true);
  void rendition.display(contents.cfiFromRange(start)).catch(() => {});
}

export function EpubEngine({ doc, initial }: { doc: Document; initial: string | null }) {
  const set = useReader((s) => s.set);
  const highlights = useReader((s) => s.highlights);
  const flow = useSettings((s) => s.values["reading.epubFlow"]);
  const typo = useTypography();
  const { bg, fg, link } = useReadingPalette(typo.theme);
  const phone = usePhoneLayout();
  const hyphenate = phone || typo.align === "justify";
  const { fontFamily, fontSize, lineHeight, textAlign, maxWidth } = readingTextStyle(typo);
  const styling = useMemo(
    () => ({ style: { fontFamily, fontSize, lineHeight, textAlign, maxWidth }, bg, fg, link, hyphenate }),
    [fontFamily, fontSize, lineHeight, textAlign, maxWidth, bg, fg, link, hyphenate],
  );
  const chapterStyle = useRef(styling);
  const hostRef = useRef<HTMLDivElement>(null);
  const bookRef = useRef<Book | null>(null);
  const rendRef = useRef<Rendition | null>(null);
  const drawn = useRef(new Map<string, string>()); // highlight id -> "color|cfi"
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tocRef = useRef<NavItem[]>([]);
  const lastCfi = useRef<string | null>(initial);
  // The position a layout change must keep (open, resize, typography), until the reader moves.
  const keep = useRef<{ cfi: string; token: number } | null>(null);
  const keepToken = useRef(0);
  /** The reader moved on purpose: drop any position still being restored. */
  const releasePosition = () => {
    keepToken.current++;
    keep.current = null;
  };
  /** Show `cfi`, then correct the page once the chapter's layout has settled. */
  const showPosition = (rendition: Rendition, cfi: string, isCurrent: () => boolean = () => true) => {
    const token = ++keepToken.current;
    keep.current = { cfi, token };
    const wanted = () => keepToken.current === token && rendRef.current === rendition && isCurrent();
    return rendition
      .display(cfi)
      .then(() => (wanted() ? settleOnCfi(rendition, cfi, wanted) : undefined))
      .finally(() => {
        if (keep.current?.token === token) keep.current = null;
      });
  };
  const readAloudHighlight = useReadAloudHighlight();
  const readAloud = useMemo<ReaderReadAloud>(() => {
    let readingSection: number | undefined;
    const load = async (direction: -1 | 1, current: boolean, signal: AbortSignal) => {
      const rendition = rendRef.current;
      const book = bookRef.current;
      const viewport = hostRef.current;
      if (!rendition || !book || !viewport) return null;

      const cfi = current ? lastCfi.current : null;
      const here = book.spine.get(current ? (cfi ?? undefined) : readingSection);
      const neighbor = direction === 1 ? here?.next() : here?.prev();
      let section = current ? (here ?? book.spine.first()) : neighbor ? book.spine.get(neighbor.index) : null;
      while (section && !signal.aborted && rendition === rendRef.current) {
        const index = section.index;
        const find = () => {
          const rendered = rendRef.current;
          return rendered ? (renditionContents(rendered).find((contents) => contents.sectionIndex === index) ?? null) : null;
        };
        const fromViewport = current && index === here?.index;
        let contents = find();
        if (!fromViewport || !contents) {
          releasePosition();
          const displayed = rendition.display(index);
          contents = await waitForReadAloudElement(viewport, find, signal, displayed);
        }
        if (signal.aborted || rendition !== rendRef.current) return null;

        const range = fromViewport && cfi?.startsWith("epubcfi(") ? contents?.range(cfi) : undefined;
        const page =
          contents &&
          createDomReadAloudPage({
            roots: () => {
              const rendered = find();
              return rendered ? [rendered.content] : [];
            },
            viewport,
            language:
              doc.language ??
              contents.document.documentElement.getAttribute("lang") ??
              contents.document.documentElement.getAttribute("xml:lang"),
            startAt: range,
            startVisible: fromViewport && !range,
            reveal: (sentence) => {
              const activeRendition = rendRef.current;
              const rendered = find();
              if (!activeRendition || !rendered) return;
              releasePosition();
              revealEpubRange(activeRendition, rendered, viewport, sentence);
            },
          });
        if (page) {
          readingSection = index;
          return page;
        }
        const next = direction === 1 ? section.next() : section.prev();
        section = next ? book.spine.get(next.index) : null;
      }
      return null;
    };
    return {
      ...readAloudHighlight,
      getCurrentPage: (signal) => load(1, true, signal),
      loadNextPage: (signal) => load(1, false, signal),
      loadPreviousPage: (signal) => load(-1, false, signal),
      getSelection: (selection) => {
        const rendition = rendRef.current;
        const viewport = hostRef.current;
        const frame = selection.range?.startContainer.ownerDocument;
        const contents = rendition && renditionContents(rendition).find((item) => item.document === frame);
        if (!rendition || !viewport || !contents) return { text: selection.text, language: doc.language };
        const find = () => renditionContents(rendition).find((item) => item.sectionIndex === contents.sectionIndex);
        return readAloudSelection(selection, {
          roots: () => {
            const rendered = find();
            return rendered ? [rendered.content] : [];
          },
          viewport,
          language: doc.language ?? frame?.documentElement.getAttribute("lang") ?? frame?.documentElement.getAttribute("xml:lang"),
          reveal: (range) => {
            const rendered = find();
            if (!rendered) return;
            releasePosition();
            revealEpubRange(rendition, rendered, viewport, range);
          },
        });
      },
    };
  }, [doc.language, readAloudHighlight]);

  useLayoutEffect(() => {
    // The content hook already styled the opening chapter. Redisplaying its CFI on ready
    // would briefly move back a page and race the reader's first turn.
    if (chapterStyle.current === styling) return;
    chapterStyle.current = styling;
    const rendition = rendRef.current;
    if (!rendition) return;
    const { style, bg, fg, link, hyphenate } = styling;
    for (const contents of renditionContents(rendition)) styleChapter(contents, style, bg, fg, link, hyphenate);
    // Keep the current passage on screen when its pagination changes.
    const passage = keep.current?.cfi ?? lastCfi.current;
    if (ready && passage) {
      showPosition(rendition, passage).catch((error) => {
        if (rendRef.current === rendition && error?.name !== "AbortError") console.warn(error);
      });
    }
  }, [styling, ready]);

  // Open book & create the rendition (recreated when flow changes).
  useEffect(() => {
    let alive = true;
    let book: Book | null = null;
    // Closing the tab can detach chapter frames before React unmounts. Release
    // epub.js's cross-frame observers first, unless the page can be resumed.
    const onPageHide = (event: PageTransitionEvent) => {
      const rendition = rendRef.current;
      if (event.persisted || !rendition) return;
      for (const contents of renditionContents(rendition)) contents.destroy();
    };
    window.addEventListener("pagehide", onPageHide);
    setReady(false);
    drawn.current.clear();
    (async () => {
      const res = await fetch(fileUrl.document(doc.id));
      if (res.status === 410) throw new Error("The file has been moved or deleted.");
      if (!res.ok) throw new Error(`Could not read file (${res.status})`);
      const data = await res.arrayBuffer();
      if (!alive) return;
      book = ePub(data as unknown as string);
      bookRef.current = book;
      await book.ready;
      if (!alive || !hostRef.current) return;

      const [navigation, metadata] = await Promise.all([book.loaded.navigation, book.loaded.metadata]);
      if (!alive || !hostRef.current) return;
      const nav = navigation as unknown as { toc: NavItem[] };
      tocRef.current = nav.toc ?? [];
      set({ toc: flattenToc(tocRef.current) });

      const rendition = book.renderTo(hostRef.current, {
        width: "100%",
        height: "100%",
        flow: flow === "scrolled" ? "scrolled-doc" : "paginated",
        spread: "auto",
        minSpreadWidth: 900,
        allowScriptedContent: false,
      });
      rendRef.current = rendition;

      const captureSelection = (cfiRange: string, range: Range, frame?: DOMRect): PendingSelection | null => {
        const text = range.toString().trim();
        if (!text || !book) return null;
        const section = book.spine.get(cfiRange);
        const sortKey = book.locations.length() ? book.locations.percentageFromCfi(cfiRange) : (section?.index ?? 0) / spineLength(book);
        const full = range.startContainer.textContent ?? "";
        const rect = range.getBoundingClientRect();
        return {
          text,
          range: range.cloneRange(),
          anchor: {
            kind: "epub",
            cfi: cfiRange,
            href: section?.href,
            quote: { exact: text, prefix: full.slice(Math.max(0, range.startOffset - 32), range.startOffset), suffix: "" },
          },
          locator: cfiRange,
          label: useReader.getState().location?.label ?? null,
          sortKey,
          rect: { x: (frame?.left ?? 0) + rect.left, y: (frame?.top ?? 0) + rect.top, w: rect.width, h: rect.height },
        };
      };

      const fonts = readingFontFaceCss();
      rendition.hooks.content.register((contents: Contents) => {
        const d = contents.document;
        const body = d.body;
        const html = d.documentElement;
        body.lang = readingLanguage(
          body.getAttribute("xml:lang"),
          body.lang,
          html.getAttribute("xml:lang"),
          html.lang,
          doc.language,
          metadata.language,
        );
        if (rendition.settings.layout !== "pre-paginated") body.setAttribute("data-bookshelf-reflow", "");
        if ((rendition.settings as { flow?: string }).flow === "paginated") html.setAttribute("data-bookshelf-paged", "");
        const style = d.createElement("style");
        style.textContent = `${fonts}\n${chapterCss}`;
        d.head.appendChild(style);
        const current = chapterStyle.current;
        styleChapter(contents, current.style, current.bg, current.fg, current.link, current.hyphenate);
        // Input inside the iframe does not reach window; end opening position settling on real interaction.
        for (const event of ["pointerdown", "touchstart", "wheel", "keydown"] as const) {
          d.addEventListener(event, endPositionSettling, { capture: true, passive: true });
        }
        // Forward keyboard shortcuts from inside the iframe to the app.
        d.addEventListener("keydown", (e: KeyboardEvent) => {
          window.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: e.key,
              code: e.code,
              ctrlKey: e.ctrlKey,
              metaKey: e.metaKey,
              shiftKey: e.shiftKey,
              altKey: e.altKey,
              bubbles: true,
            }),
          );
        });
        // The live range is ready on double-click, before epub.js emits its debounced selection.
        d.addEventListener("dblclick", (e: MouseEvent) => {
          const sel = d.getSelection();
          if (!sel || sel.isCollapsed || !sel.rangeCount) return;
          const range = sel.getRangeAt(0);
          const frame = d.defaultView?.frameElement?.getBoundingClientRect();
          const selection = captureSelection(contents.cfiFromRange(range), range, frame);
          if (!selection) return;
          window.dispatchEvent(
            new CustomEvent<ReaderFrameDoubleClick>("bookshelf:dblclick", {
              detail: { x: (frame?.left ?? 0) + e.clientX, y: (frame?.top ?? 0) + e.clientY, selection },
            }),
          );
        });
        d.addEventListener("mouseup", () => {
          const sel = d.getSelection();
          if (!sel || sel.isCollapsed) useReader.getState().set({ selection: null });
        });
      });

      const chapterLabel = (href: string) => {
        const base = href.split("#")[0];
        const find = (items: NavItem[]): NavItem | undefined => {
          for (const i of items) {
            if (i.href.split("#")[0].endsWith(base) || base.endsWith(i.href.split("#")[0])) return i;
            const sub = find(i.subitems ?? []);
            if (sub) return sub;
          }
        };
        return find(tocRef.current)?.label.trim();
      };

      // The newly mapped page can start earlier than the saved passage, even on reopen.
      // Keep the exact passage through reflow until a deliberate turn changes the token.
      let restored: { cfi: string; token: number } | null = null;
      const restorePassage = (passage: string) => {
        const display = showPosition(rendition, passage, () => alive);
        const dir = hostRef.current?.querySelector<HTMLElement>(".epub-container")?.dir;
        if (flow !== "scrolled" && rendition.settings.layout !== "pre-paginated" && dir !== "rtl" && passage.startsWith("epubcfi(")) {
          restored = keep.current;
        }
        return display;
      };
      const reportLocation = (loc: {
        atEnd?: boolean;
        end: { cfi: string };
        start: { cfi: string; href: string; percentage: number; index: number; displayed: { page: number; total: number } };
      }) => {
        const b = bookRef.current;
        if (!alive || !b) return;
        let locator = loc.start.cfi;
        if (restored && restored.token === keepToken.current) {
          const anchor = new EpubCFI(restored.cfi);
          if (anchor.compare(locator, anchor) <= 0 && anchor.compare(anchor, loc.end.cfi) <= 0) locator = restored.cfi;
          else if (keep.current === restored) {
            // Ignore intermediate pages while the layout settles.
            return;
          } else restored = null;
        }
        lastCfi.current = locator;
        const hasLocs = b.locations.length() > 0;
        // Locations are 1600 characters apart: on a phone the last one starts pages before the end, and a wide
        // spread can start before it. Only the last page finishes the book.
        const reached = hasLocs ? b.locations.percentageFromCfi(locator) : loc.start.index / spineLength(b);
        // epub.js rounds to whole screens when scrolling, so check that the text is really at its bottom.
        const scroller = flow === "scrolled" ? hostRef.current?.querySelector(".epub-container") : null;
        const below = scroller ? scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop : 0;
        const progress = loc.atEnd && below < 4 ? 1 : Math.min(reached, 0.99);
        const locIndex = hasLocs ? (b.locations.locationFromCfi(locator) as unknown as number) : null;
        const chapter = chapterLabel(loc.start.href) ?? `Section ${loc.start.index + 1}`;
        set({
          location: {
            locator,
            progress,
            label: chapter,
            sectionHref: loc.start.href,
            page: locIndex !== null ? locIndex + 1 : undefined,
            total: hasLocs ? b.locations.length() : undefined,
            readKey: locIndex !== null ? `l${locIndex}` : `${loc.start.href}#${loc.start.displayed.page}`,
          },
        });
      };
      rendition.on("relocated", reportLocation);

      rendition.on("selected", (cfiRange: string, contents: Contents) => {
        const range = rendition.getRange(cfiRange);
        if (!range) return;
        const frame = (contents.window as Window).frameElement?.getBoundingClientRect();
        const selection = captureSelection(cfiRange, range, frame);
        if (selection) set({ activeHighlight: null, selection });
      });

      // Locations power progress %, so generate (or load cached) in the background.
      const cached = await api.cacheGet(doc.id, "epub-locations").catch(() => null);
      if (!alive) return;
      if (cached) book.locations.load(cached);

      // A flow change rebuilds the rendition. Use the latest passage, as on resize or rotation.
      const start = lastCfi.current || initial || undefined;
      rendition.on("resized", () => {
        const passage = keep.current?.cfi ?? lastCfi.current;
        if (alive && passage) restorePassage(passage).catch(() => {});
      });
      await (start ? restorePassage(start) : rendition.display()).catch(() => (alive ? rendition.display() : undefined));
      if (!alive) return;
      setReady(true);

      if (!cached) {
        book.locations
          .generate(1600)
          .then(() => {
            if (!alive || !bookRef.current) return;
            api.cacheSet(doc.id, "epub-locations", bookRef.current.locations.save(), doc.contentHash).catch(() => {});
            const cur = rendition.currentLocation() as unknown as Parameters<typeof reportLocation>[0];
            if (cur?.start) reportLocation(cur);
          })
          .catch(() => {});
      }
    })().catch((e) => alive && setError(e?.message ?? String(e)));

    return () => {
      alive = false;
      window.removeEventListener("pagehide", onPageHide);
      rendRef.current?.destroy();
      rendRef.current = null;
      book?.destroy();
      bookRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc.id, flow]);

  // Sync highlights with the rendition.
  useEffect(() => {
    const r = rendRef.current;
    if (!r || !ready) return;
    const want = new Map(highlights.filter((h) => h.anchor.kind === "epub").map((h) => [h.id, h]));
    // Remove highlights that were deleted or changed colour.
    for (const [id, drawnAs] of [...drawn.current]) {
      const h = want.get(id);
      if (!h || drawnAs !== `${h.color}|${(h.anchor as { cfi: string }).cfi}`) {
        try {
          r.annotations.remove(drawnAs.split("|")[1], "highlight");
        } catch {
          /* already gone */
        }
        drawn.current.delete(id);
      }
    }
    for (const h of want.values()) {
      if (drawn.current.has(h.id) || h.anchor.kind !== "epub") continue;
      const cfi = h.anchor.cfi;
      r.annotations.highlight(
        cfi,
        { id: h.id },
        (e: MouseEvent | TouchEvent) => {
          // epub.js also fires this on touchstart, which would open the highlight before a long
          // press can start a text selection inside it. A tap still sends a click afterwards.
          if (e.type === "touchstart") return;
          const b = (e.target as Element).getBoundingClientRect();
          useReader
            .getState()
            .set({ activeHighlight: { id: h.id, rect: { x: b.left, y: b.top, w: b.width, h: b.height } }, selection: null });
        },
        "bs-hl",
        { fill: swatchOf(h.color), "fill-opacity": "0.38", "mix-blend-mode": "multiply" },
      );
      drawn.current.set(h.id, `${h.color}|${cfi}`);
    }
  }, [highlights, ready]);

  // Imperative API.
  useEffect(() => {
    if (!ready) return;
    set({
      engine: {
        readAloud,
        goTo: (loc) => {
          const r = rendRef.current;
          if (!r) return;
          if (/^\d+(\.\d+)?$/.test(loc) && bookRef.current?.locations.length()) {
            showPosition(r, bookRef.current.locations.cfiFromPercentage(Number(loc))).catch(() => {});
          } else if (loc.startsWith("epubcfi(")) showPosition(r, loc).catch(() => {});
          else {
            releasePosition();
            r.display(loc).catch(() => {});
          }
        },
        goToHighlight: (h) => {
          const r = rendRef.current;
          if (r && h.anchor.kind === "epub") showPosition(r, h.anchor.cfi).catch(() => {});
          set({ activeHighlight: null });
        },
        goToPage: (p) => {
          const b = bookRef.current;
          if (!b?.locations.length()) return;
          const r = rendRef.current;
          if (r) showPosition(r, b.locations.cfiFromLocation(p - 1)).catch(() => {});
        },
        next: () => {
          releasePosition();
          void rendRef.current?.next();
        },
        swipe: createPageSlide(() => rendRef.current, releasePosition),
        prev: () => {
          releasePosition();
          void rendRef.current?.prev();
        },
        clearSelection: () => {
          const r = rendRef.current as unknown as { getContents?: () => Contents[] };
          r?.getContents?.().forEach((c) => c.window.getSelection()?.removeAllRanges());
        },
        bookmarkTarget: () => {
          const loc = useReader.getState().location;
          if (!loc) return null;
          return { locator: loc.locator, label: `${loc.label} · ${Math.round(loc.progress * 100)}%`, sortKey: loc.progress };
        },
      },
    });
  }, [ready, set, readAloud]);

  if (error) return <EngineError message={error} />;
  return (
    <div className="relative h-full motion-safe:transition-colors" style={{ background: bg, color: fg }}>
      {!ready && (
        <div className="absolute inset-0 z-10" style={{ background: bg }}>
          <EngineLoading />
        </div>
      )}
      <div className="mx-auto h-full px-4 md:px-8" style={{ paddingBlock: flow === "scrolled" ? undefined : 28 }}>
        <div
          ref={hostRef}
          className="h-full"
          style={flow !== "scrolled" ? { touchAction: "pan-y pinch-zoom", overscrollBehavior: "none" } : undefined}
        />
      </div>
    </div>
  );
}
