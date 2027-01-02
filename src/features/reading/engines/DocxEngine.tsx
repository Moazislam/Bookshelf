import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { renderAsync } from "docx-preview";
import { toast } from "sonner";
import { usePhoneLayout } from "@/components/ui/Sheet";
import { fileUrl } from "@/services/api";
import type { Anchor, Document as BookDocument } from "@/types";
import { HIGHLIGHT_COLORS, locateQuote, paintMark, quoteFrom, useReader, type PendingSelection, type ReaderEngine } from "../store";
import { endPositionSettling } from "../position";
import { useTouchSelection } from "../useTouchSelection";
import { EngineError, EngineLoading, readingTextStyle, useReadingPalette, useTypography } from "./common";
import { charRect, markFindMatches, offsetAtPoint, offsetOf, wrapRange } from "./domText";
import { readFlowAloud, useReadAloudHighlight } from "./readAloudSource";
import { parentFrameRect, readingFontFaceCss, type ReaderFrameDoubleClick } from "./readerFrame";
import { readingLanguage } from "./readingLanguage";

interface WordView {
  root: HTMLElement;
  wrapper: HTMLElement;
  pages: HTMLElement[];
  paragraphs: HTMLElement[];
  paragraphIndexMismatch: boolean;
}

interface WordNode {
  type: string;
  children?: WordNode[];
}

// docx-preview can split one source paragraph into two rendered paragraphs at
// a hard page break. Include nested table cells, but only in the document body.
function countParagraphs(node: WordNode): number {
  let count = node.type === "paragraph" ? 1 : 0;
  for (const child of node.children ?? []) count += countParagraphs(child);
  return count;
}

const pageClass = "bs-docx";
const paragraphInset = 16;
const headingClass = new RegExp(`^${pageClass}_(title|heading-?[1-3])$`);
const textEncoder = new TextEncoder();
const highlightProperties = HIGHLIGHT_COLORS.map((color) => `--hl-${color}`);
// Keep the Word page box and inline formatting. Reader width only constrains body paragraphs.
const viewerCss = `
  html, body { margin: 0; overflow: clip; }
  body {
    font-family: "Inter Variable", ui-sans-serif, system-ui, "Segoe UI", sans-serif;
    font-size: 14px;
    line-height: 1.5;
    -webkit-font-smoothing: antialiased;
    user-select: text;
  }
  .${pageClass}-wrapper > section.${pageClass} {
    background: var(--reader-bg);
    color: var(--reader-fg);
    hyphens: inherit;
  }
  section.${pageClass} > article > p:not(:has(img, svg)) {
    max-inline-size: var(--reader-line-length);
    margin-inline: auto;
  }
  section.${pageClass} > article > p:where(:not([class*="${pageClass}_heading"], [class*="${pageClass}_title"])) {
    font-family: var(--reader-font);
    font-size: var(--reader-font-size);
    line-height: var(--reader-line-height);
    text-align: var(--reader-align);
  }
  .${pageClass} :is(pre, code) { hyphens: none !important; }
  ::selection { background: color-mix(in srgb, var(--accent) 28%, transparent); }
  mark.bs-hl, mark.bs-search { color: inherit; }
  mark.bs-hl { background-color: var(--hl); border-radius: 2px; cursor: pointer; }
  mark.bs-search { background-color: color-mix(in srgb, var(--accent) 35%, transparent); }
  ${HIGHLIGHT_COLORS.map((color) => `.hl-${color} { --hl: var(--hl-${color}); }`).join("\n")}
  .hl-custom { --hl: color-mix(in srgb, var(--hl-custom) var(--hl-opacity), transparent); }
`;

function isHeading(paragraph: HTMLElement) {
  return [...paragraph.classList].some((name) => headingClass.test(name));
}

function searchWords(text: string) {
  return (
    text
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .match(/[\p{L}\p{N}]+/gu) ?? []
  );
}

function matchingParagraph(paragraphs: HTMLElement[], start: number, query: string) {
  const terms = searchWords(query).slice(0, 12);
  let prefixMatch: HTMLElement | undefined;
  let bytes = 0;
  for (let i = start; i < paragraphs.length; i++) {
    const paragraph = paragraphs[i];
    const text = paragraph.textContent?.trim() ?? "";
    if (!text) continue;
    const size = textEncoder.encode(text).length;
    // A result points to a chunk. Stay within the estimated heading and size boundaries.
    if (i > start && (isHeading(paragraph) || bytes + 2 + size > 3000)) break;
    bytes += size + (bytes ? 2 : 0);
    const lower = text.toLowerCase();
    if (lower.includes(query)) return paragraph;
    if (!prefixMatch && terms.length) {
      const words = searchWords(lower);
      if (terms.every((term) => words.some((word) => word.startsWith(term)))) prefixMatch = paragraph;
    }
  }
  return prefixMatch;
}

function resolveAnchor(full: string, anchor: Extract<Anchor, { kind: "text" }>) {
  if (full.slice(anchor.start, anchor.end) === anchor.quote.exact) return anchor.start;
  return locateQuote(full, anchor.quote, anchor.start);
}

function scrollRange(scroll: HTMLElement) {
  return Math.max(0, scroll.scrollHeight - scroll.clientHeight);
}

// Use the same body paragraph indices and inset as goTo. Page padding, headers
// and footers can leave the reading line outside any paragraph.
function visibleParagraph(paragraphs: HTMLElement[], top: number, height: number) {
  const line = top + paragraphInset;
  let low = 0;
  let high = paragraphs.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (paragraphs[mid].getBoundingClientRect().bottom <= line) low = mid + 1;
    else high = mid;
  }
  const rect = paragraphs[low]?.getBoundingClientRect();
  if (rect && rect.height > 0 && rect.top < top + height) return `p${low}@0`;
}

function scrollToRect(scroll: HTMLElement, rect: DOMRect, frameDocument: Document, offset = 0) {
  const top = parentFrameRect(rect, frameDocument).top;
  scroll.scrollTo({ top: scroll.scrollTop + top - scroll.getBoundingClientRect().top + offset });
}

function readSelection(selection: Selection, root: HTMLElement): PendingSelection | null {
  if (selection.isCollapsed || !selection.rangeCount) return null;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.commonAncestorContainer)) return null;
  const text = range.toString().trim();
  if (!text) return null;
  const start = offsetOf(root, range.startContainer, range.startOffset);
  const end = offsetOf(root, range.endContainer, range.endOffset);
  const rect = parentFrameRect(range.getBoundingClientRect(), root.ownerDocument);
  return {
    text,
    range: range.cloneRange(),
    anchor: { kind: "text", start, end, quote: quoteFrom(root.textContent ?? "", start, end) },
    locator: `c${start}`,
    label: useReader.getState().location?.label ?? null,
    sortKey: start,
    rect: { x: rect.left, y: rect.top, w: rect.width, h: rect.height },
  };
}

export function DocxEngine({ doc, initial }: { doc: BookDocument; initial: string | null }) {
  const set = useReader((s) => s.set);
  const highlights = useReader((s) => s.highlights);
  const findQuery = useReader((s) => s.findQuery);
  const activeId = useReader((s) => s.activeHighlight?.id);
  const typo = useTypography();
  const { bg, fg, link, dark } = useReadingPalette(typo.theme);
  const phone = usePhoneLayout();
  const { fontFamily, fontSize, lineHeight, textAlign, maxWidth } = readingTextStyle(typo);
  const lang = readingLanguage(doc.language);
  const scrollRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [view, setView] = useState<WordView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const readAloudHighlight = useReadAloudHighlight();
  // Fits the pages to the reader again and keeps the reading position, after the text reflows.
  const refit = useRef<(() => void) | null>(null);

  useLayoutEffect(() => {
    // A new frame holds an about:blank document in quirks mode. Replace it before the reader's
    // frame listeners attach (document.open drops listeners) so pages lay out as in the app.
    const frameDocument = frameRef.current?.contentDocument;
    if (!frameDocument || frameDocument.compatMode === "CSS1Compat") return;
    frameDocument.open();
    frameDocument.write("<!DOCTYPE html><html><head></head><body></body></html>");
    frameDocument.close();
  }, []);

  useEffect(() => {
    const frameDocument = frameRef.current?.contentDocument;
    if (!frameDocument?.body) {
      setError("Could not create the Word document viewer.");
      return;
    }
    const abort = new AbortController();
    // Give each render its own containers so a stale render can only update detached nodes.
    const root = frameDocument.createElement("div");
    root.style.display = "flow-root";
    const styleContainer = frameDocument.createElement("div");
    const stylesheet = frameDocument.createElement("style");
    let generatedStyles: Element[] = [];

    (async () => {
      const res = await fetch(fileUrl.document(doc.id), { signal: abort.signal });
      if (res.status === 410) throw new Error("The file has been moved or deleted.");
      if (!res.ok) throw new Error(`Could not read file (${res.status})`);
      const blob = await res.blob();
      if (abort.signal.aborted) return;
      const word: { documentPart?: { body?: WordNode } } | undefined = await renderAsync(blob, root, styleContainer, {
        className: pageClass,
        inWrapper: true,
        ignoreLastRenderedPageBreak: true,
        breakPages: true,
        experimental: false,
        renderAltChunks: false,
        useBase64URL: true,
      });
      if (abort.signal.aborted) return;

      const wrapper = root.querySelector<HTMLElement>(`.${pageClass}-wrapper`);
      if (!wrapper) throw new Error("Could not render this Word document.");
      wrapper.style.background = "transparent";
      wrapper.style.padding = "0";
      const pages = [...wrapper.querySelectorAll<HTMLElement>(`:scope > section.${pageClass}`)];
      // Page headers, footers, and footnotes live outside the body articles.
      const paragraphs = [...wrapper.querySelectorAll<HTMLElement>(`:scope > section.${pageClass} > article p`)];
      const body = word?.documentPart?.body;
      const paragraphIndexMismatch = !body || countParagraphs(body) !== paragraphs.length;
      const toc = paragraphs.flatMap((p, index) => {
        const label = p.textContent?.trim().replace(/\s+/g, " ");
        return label && isHeading(p) ? [{ label, locator: `p${index}@0`, children: [] }] : [];
      });
      stylesheet.textContent = `${readingFontFaceCss()}\n${viewerCss}`;
      generatedStyles = [...styleContainer.children];
      frameDocument.head.append(...generatedStyles, stylesheet);
      frameDocument.body.append(root);
      set({ toc });
      setView({ root, wrapper, pages, paragraphs, paragraphIndexMismatch });
    })().catch((e) => {
      if (abort.signal.aborted) return;
      console.warn(e);
      setError(e?.message ?? "Could not read this Word document.");
    });
    return () => {
      abort.abort();
      root.remove();
      stylesheet.remove();
      for (const style of generatedStyles) style.remove();
    };
  }, [doc.id, set]);

  useLayoutEffect(() => {
    if (!view) return;
    const root = view.root;
    root.lang = lang;
    root.style.hyphens = phone || textAlign === "justify" ? "auto" : "manual";
    for (const [property, value] of Object.entries({
      "--reader-bg": bg,
      "--reader-fg": fg,
      "--reader-font": fontFamily,
      "--reader-font-size": `${fontSize}px`,
      "--reader-line-height": lineHeight,
      "--reader-align": textAlign,
      "--reader-line-length": maxWidth,
      "--accent": link,
      "--hl-opacity": dark ? "32%" : "45%",
    })) {
      if (value === undefined) root.style.removeProperty(property);
      else root.style.setProperty(property, String(value));
    }
    // A page that does not overflow keeps its height, so the resize observer may not see this reflow.
    refit.current?.();
  }, [view, lang, bg, fg, link, dark, fontFamily, fontSize, lineHeight, textAlign, maxWidth, phone]);

  useLayoutEffect(() => {
    if (!view) return;
    const syncHighlights = () => {
      const css = getComputedStyle(document.documentElement);
      for (const property of highlightProperties) view.root.style.setProperty(property, css.getPropertyValue(property).trim());
    };
    syncHighlights();
    const observer = new MutationObserver(syncHighlights);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-palette"] });
    return () => observer.disconnect();
  }, [view]);

  useLayoutEffect(() => {
    if (!view) return;
    const { root } = view;
    const scroll = scrollRef.current;
    const top = scroll?.scrollTop ?? 0;
    for (const mark of [...root.querySelectorAll("mark.bs-hl, mark.bs-search")].reverse()) mark.replaceWith(...mark.childNodes);
    root.normalize();

    const full = root.textContent ?? "";
    for (const highlight of highlights) {
      if (highlight.anchor.kind !== "text") continue;
      const start = resolveAnchor(full, highlight.anchor);
      if (start < 0) continue;
      wrapRange(root, start, start + highlight.anchor.quote.exact.length, () => {
        const mark = root.ownerDocument.createElement("mark");
        mark.className = "bs-hl";
        paintMark(mark, highlight.color);
        mark.dataset.id = highlight.id;
        return mark;
      });
    }
    markFindMatches(root, findQuery);
    if (scroll) scroll.scrollTop = top;
  }, [view, highlights, findQuery]);

  useLayoutEffect(() => {
    for (const mark of view?.root.querySelectorAll<HTMLElement>("mark.bs-hl") ?? []) {
      mark.style.outline = mark.dataset.id === activeId ? "2px solid var(--accent)" : "";
    }
  }, [view, highlights, findQuery, activeId]);

  useLayoutEffect(() => {
    const scroll = scrollRef.current;
    const host = hostRef.current;
    const iframe = frameRef.current;
    if (!view || !scroll || !host || !iframe) return;
    const { root, wrapper, pages, paragraphs } = view;
    const frameDocument = root.ownerDocument;
    const jumpToRect = (rect: DOMRect, offset: number) => scrollToRect(scroll, rect, frameDocument, offset);

    const scrollToText = (offset: number) => {
      const rect = charRect(root, offset);
      if (rect) jumpToRect(rect, -32);
    };

    // The first visible character and how far below the top of the reader it is drawn.
    let anchor: { offset: number; top: number } | null = null;
    const measureAnchor = () => {
      const top = scroll.getBoundingClientRect().top;
      const frameTop = iframe.getBoundingClientRect().top;
      const bounds = root.getBoundingClientRect();
      const offset = offsetAtPoint(root, bounds.left + bounds.width / 2, Math.max(top - frameTop + 8, bounds.top + 2));
      const rect = offset === null ? null : charRect(root, offset);
      anchor = offset !== null && rect ? { offset, top: parentFrameRect(rect, frameDocument).top - top } : null;
      return visibleParagraph(paragraphs, top - frameTop, scroll.clientHeight);
    };
    const keepAnchor = () => {
      const rect = anchor && charRect(root, anchor.offset);
      if (anchor && rect) scroll.scrollTop += parentFrameRect(rect, frameDocument).top - scroll.getBoundingClientRect().top - anchor.top;
    };

    const goTo = (locator: string) => {
      const paragraph = /^p(\d+)(?:@(\d+(?:\.\d*)?|\.\d+))?$/.exec(locator);
      if (paragraph) {
        const index = Number(paragraph[1]);
        const target = paragraphs[index];
        const query = useReader.getState().findQuery.trim().toLowerCase();
        if (target) {
          const rect = target.getBoundingClientRect();
          if (paragraph[2] === undefined && query) {
            // Full-text hits give the first paragraph of a chunk. Find the matching
            // paragraph from there so a hit deep inside the chunk is visible.
            const match = matchingParagraph(paragraphs, index, query);
            if (match) {
              const jump = match.querySelector("mark.bs-search") ?? match;
              jumpToRect(jump.getBoundingClientRect(), -16);
              return;
            }
          }
          const offset = Math.min(1, Number(paragraph[2] ?? 0)) * rect.height;
          jumpToRect(rect, offset - paragraphInset);
        } else if (query) {
          const offset = locateQuote((root.textContent ?? "").toLowerCase(), { exact: query, prefix: "", suffix: "" });
          if (offset >= 0) scrollToText(offset);
        }
      } else if (/^c\d+$/.test(locator)) {
        scrollToText(Number(locator.slice(1)));
      } else if (locator.trim() && Number.isFinite(Number(locator))) {
        scroll.scrollTop = scrollRange(scroll) * Math.max(0, Math.min(1, Number(locator)));
      }
    };

    const report = () => {
      const paragraphLocator = measureAnchor();
      const max = scrollRange(scroll);
      const progress = max > 0 ? Math.max(0, Math.min(1, scroll.scrollTop / max)) : 1;
      const screenHeight = Math.max(1, scroll.clientHeight);
      set({
        location: {
          locator: progress.toFixed(6),
          paragraphLocator,
          paragraphIndexMismatch: view.paragraphIndexMismatch,
          progress,
          label: `${Math.round(progress * 100)}%`,
          readKey: String(Math.floor(scroll.scrollTop / screenHeight)),
        },
      });
    };

    const fitHeight = () => {
      // The frame grows with its pages, so the reader keeps one scroller for position and progress.
      const height = `${Math.max(1, Math.ceil(root.getBoundingClientRect().height))}px`;
      if (iframe.style.height !== height) iframe.style.height = height;
    };
    const fit = () => {
      const naturalWidth = pages.reduce((width, page) => Math.max(width, page.offsetWidth), 1);
      const scale = String(Math.max(1, Math.min(naturalWidth, host.clientWidth)) / naturalWidth);
      const zoomed = wrapper.style.zoom !== scale;
      const max = scrollRange(scroll);
      const progress = max > 0 ? scroll.scrollTop / max : 0;
      if (zoomed) wrapper.style.zoom = scale;
      fitHeight();
      // Zoom, font, line length and late images move the text: keep the first visible character in place.
      if (anchor) keepAnchor();
      else if (zoomed) scroll.scrollTop = progress * scrollRange(scroll);
    };

    fit();
    if (initial) goTo(initial);
    report();
    refit.current = fit;

    let frame = 0;
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(report);
    };
    scroll.addEventListener("scroll", onScroll, { passive: true });
    // Images and fonts inside the frame change its content height after the first layout.
    // Refit in the next frame: a zoom change resizes the observed root again.
    let resizeFrame = 0;
    const resize = new ResizeObserver(() => {
      cancelAnimationFrame(resizeFrame);
      resizeFrame = requestAnimationFrame(() => {
        fit();
        report();
      });
    });
    resize.observe(scroll);
    resize.observe(root);

    const step = (direction: number) => scroll.scrollBy({ top: direction * scroll.clientHeight * 0.9, behavior: "smooth" });
    const engine: ReaderEngine = {
      goTo,
      readAloud: { ...readFlowAloud(() => wrapper, scroll, doc.language), ...readAloudHighlight },
      goToHighlight: (highlight) => {
        const mark = root.querySelector<HTMLElement>(`mark.bs-hl[data-id="${CSS.escape(highlight.id)}"]`);
        if (mark) jumpToRect(mark.getBoundingClientRect(), -scroll.clientHeight / 2);
        else if (highlight.anchor.kind === "text") {
          const offset = resolveAnchor(root.textContent ?? "", highlight.anchor);
          if (offset >= 0) scrollToText(offset);
        }
        set({ activeHighlight: null });
      },
      next: () => step(1),
      prev: () => step(-1),
      clearSelection: () => frameDocument.getSelection()?.removeAllRanges(),
      bookmarkTarget: () => {
        const { location } = useReader.getState();
        if (!location) return null;
        return { locator: location.locator, label: location.label, sortKey: location.progress };
      },
    };
    set({ engine });

    return () => {
      refit.current = null;
      cancelAnimationFrame(frame);
      cancelAnimationFrame(resizeFrame);
      scroll.removeEventListener("scroll", onScroll);
      resize.disconnect();
      if (useReader.getState().engine === engine) set({ engine: null });
    };
  }, [view, set, initial, doc.language, readAloudHighlight]);

  const captureSelection = useCallback(
    (live: Selection, root: HTMLElement) => {
      const selection = readSelection(live, root);
      if (selection) set({ activeHighlight: null, selection });
    },
    [set],
  );
  useTouchSelection(!!view, () => view?.root, captureSelection);

  useEffect(() => {
    if (!view) return;
    const { root } = view;
    const frameDocument = root.ownerDocument;
    let selectionTimer = 0;
    const targetElement = (e: Event) => {
      const node = e.target as Node | null;
      return node?.nodeType === Node.ELEMENT_NODE ? (node as Element) : node?.parentElement;
    };
    const onPointerUp = (e: PointerEvent) => {
      const target = targetElement(e);
      window.clearTimeout(selectionTimer);
      selectionTimer = window.setTimeout(() => {
        const selection = frameDocument.getSelection();
        if (!selection) return;
        if (!selection.isCollapsed) {
          captureSelection(selection, root);
          return;
        }
        const mark = target?.closest<HTMLElement>("mark.bs-hl");
        const id = mark?.dataset.id;
        const rect = mark && parentFrameRect(mark.getBoundingClientRect(), frameDocument);
        set({
          selection: null,
          activeHighlight: id && rect ? { id, rect: { x: rect.left, y: rect.top, w: rect.width, h: rect.height } } : null,
        });
      }, 0);
    };
    const onDoubleClick = (e: MouseEvent) => {
      const live = frameDocument.getSelection();
      const selection = live && readSelection(live, root);
      if (!selection) return;
      window.clearTimeout(selectionTimer);
      set({ activeHighlight: null, selection });
      const point = parentFrameRect(new DOMRect(e.clientX, e.clientY), frameDocument);
      window.dispatchEvent(
        new CustomEvent<ReaderFrameDoubleClick>("bookshelf:dblclick", {
          detail: { x: point.x, y: point.y, selection },
        }),
      );
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const forwarded = new KeyboardEvent("keydown", {
        key: e.key,
        code: e.code,
        repeat: e.repeat,
        isComposing: e.isComposing,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        shiftKey: e.shiftKey,
        altKey: e.altKey,
        bubbles: true,
        cancelable: true,
      });
      if (!window.dispatchEvent(forwarded)) {
        e.preventDefault();
        return;
      }
      const scroll = scrollRef.current;
      if (!scroll || e.altKey || e.ctrlKey || e.metaKey || e.isComposing) return;
      // The frame has no scroller of its own for the browser's usual scroll keys.
      if (e.key === " ") scroll.scrollBy({ top: scroll.clientHeight * (e.shiftKey ? -0.9 : 0.9) });
      else if (e.shiftKey) return;
      else if (e.key === "ArrowDown" || e.key === "ArrowUp") scroll.scrollBy({ top: e.key === "ArrowDown" ? 40 : -40 });
      else if (e.key === "Home" || e.key === "End") scroll.scrollTo({ top: e.key === "Home" ? 0 : scrollRange(scroll) });
      else return;
      e.preventDefault();
    };
    const onLink = (e: MouseEvent) => {
      const link = targetElement(e)?.closest("a[href]");
      if (!link) return;
      e.preventDefault();
      const selection = frameDocument.getSelection();
      if (e.button > 1 || (selection && !selection.isCollapsed && selection.containsNode(link, true))) return;
      const href = link.getAttribute("href")?.trim() ?? "";
      if (href.startsWith("#")) {
        let name = href.slice(1);
        try {
          name = decodeURIComponent(name);
        } catch {
          // Word bookmark names can also be literal strings.
        }
        if (!name) return;
        const escaped = CSS.escape(name);
        const target = root.querySelector<HTMLElement>(`#${escaped}, a[name="${escaped}"]`);
        const scroll = scrollRef.current;
        if (target && scroll) scrollToRect(scroll, target.getBoundingClientRect(), frameDocument, -16);
      } else if (/^(https?:|mailto:|tel:)/i.test(href)) {
        openUrl(href).catch((err) => {
          console.warn(err);
          toast.error("Could not open link");
        });
      }
    };

    const settlingEvents = ["pointerdown", "touchstart", "wheel", "keydown"] as const;
    for (const event of settlingEvents) frameDocument.addEventListener(event, endPositionSettling, { capture: true, passive: true });
    frameDocument.addEventListener("pointerup", onPointerUp);
    frameDocument.addEventListener("dblclick", onDoubleClick);
    frameDocument.addEventListener("keydown", onKeyDown);
    frameDocument.addEventListener("click", onLink);
    frameDocument.addEventListener("auxclick", onLink);
    return () => {
      for (const event of settlingEvents) frameDocument.removeEventListener(event, endPositionSettling, true);
      frameDocument.removeEventListener("pointerup", onPointerUp);
      frameDocument.removeEventListener("dblclick", onDoubleClick);
      frameDocument.removeEventListener("keydown", onKeyDown);
      frameDocument.removeEventListener("click", onLink);
      frameDocument.removeEventListener("auxclick", onLink);
      window.clearTimeout(selectionTimer);
    };
  }, [view, set, captureSelection]);

  if (error) return <EngineError message={error} />;
  return (
    <div className="relative h-full" style={{ background: bg, color: fg }}>
      {!view && (
        <div className="absolute inset-0 z-10" style={{ background: bg }}>
          <EngineLoading />
        </div>
      )}
      <div ref={scrollRef} dir="ltr" data-docx-scroll="" className="h-full overflow-auto px-3 py-5">
        <div ref={hostRef}>
          {/* No allow-scripts: the parent reaches the document, but its CSS cannot style the app. */}
          <iframe ref={frameRef} sandbox="allow-same-origin" title={doc.title} className="block h-px w-full border-0" />
        </div>
      </div>
    </div>
  );
}
