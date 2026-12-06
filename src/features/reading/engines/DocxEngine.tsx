import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { renderAsync } from "docx-preview";
import { toast } from "sonner";
import { fileUrl } from "@/services/api";
import type { Anchor, Document } from "@/types";
import { locateQuote, paintMark, quoteFrom, useReader, type ReaderEngine } from "../store";
import { useTouchSelection } from "../useTouchSelection";
import { EngineError, EngineLoading } from "./common";
import { markFindMatches, offsetOf, pointFromOffset, wrapRange } from "./domText";
import { readFlowAloud, useReadAloudHighlight } from "./readAloudSource";

interface WordView {
  root: HTMLElement;
  wrapper: HTMLElement;
  pages: HTMLElement[];
  paragraphs: HTMLElement[];
}

const pageClass = "bs-docx";
const headingClass = new RegExp(`^${pageClass}_(title|heading-?[1-3])$`);
const textEncoder = new TextEncoder();

function isHeading(paragraph: HTMLElement) {
  return [...paragraph.classList].some((name) => headingClass.test(name));
}

function searchWords(text: string) {
  return text.normalize("NFD").replace(/\p{M}/gu, "").match(/[\p{L}\p{N}]+/gu) ?? [];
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

function scrollToRect(scroll: HTMLElement, rect: DOMRect, offset = 0) {
  scroll.scrollTo({ top: scroll.scrollTop + rect.top - scroll.getBoundingClientRect().top + offset });
}

export function DocxEngine({ doc, initial }: { doc: Document; initial: string | null }) {
  const set = useReader((s) => s.set);
  const highlights = useReader((s) => s.highlights);
  const findQuery = useReader((s) => s.findQuery);
  const activeId = useReader((s) => s.activeHighlight?.id);
  const scrollRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const styleRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<WordView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const readAloudHighlight = useReadAloudHighlight();

  useEffect(() => {
    const host = hostRef.current, styles = styleRef.current;
    if (!host || !styles) return;
    const abort = new AbortController();
    // Give each render its own containers so a stale render can only update detached nodes.
    const root = document.createElement("div");
    const styleContainer = document.createElement("div");
    host.append(root);
    styles.append(styleContainer);

    (async () => {
      const res = await fetch(fileUrl.document(doc.id), { signal: abort.signal });
      if (res.status === 410) throw new Error("The file has been moved or deleted.");
      if (!res.ok) throw new Error(`Could not read file (${res.status})`);
      const blob = await res.blob();
      if (abort.signal.aborted) return;
      await renderAsync(blob, root, styleContainer, {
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
      const toc = paragraphs.flatMap((p, index) => {
        const label = p.textContent?.trim().replace(/\s+/g, " ");
        return label && isHeading(p) ? [{ label, locator: `p${index}@0`, children: [] }] : [];
      });
      set({ toc });
      setView({ root, wrapper, pages, paragraphs });
    })().catch((e) => {
      if (abort.signal.aborted) return;
      console.warn(e);
      setError(e?.message ?? "Could not read this Word document.");
    });
    return () => {
      abort.abort();
      root.remove();
      styleContainer.remove();
    };
  }, [doc.id, set]);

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
        const mark = document.createElement("mark");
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
    if (!view || !scroll) return;
    const { root, wrapper, pages, paragraphs } = view;

    const scrollToText = (offset: number) => {
      // Resolve the end of the first character so a match at a text-node boundary
      // scrolls to the next node rather than the end of the preceding paragraph.
      const point = pointFromOffset(root, offset + 1);
      if (!point) return;
      const range = document.createRange();
      range.setStart(point.node, point.offset - 1);
      range.setEnd(point.node, point.offset);
      scrollToRect(scroll, range.getBoundingClientRect(), -32);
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
              scrollToRect(scroll, jump.getBoundingClientRect(), -16);
              return;
            }
          }
          const offset = Math.min(1, Number(paragraph[2] ?? 0)) * rect.height;
          scrollToRect(scroll, rect, offset - 16);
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
      const max = scrollRange(scroll);
      const progress = max > 0 ? Math.max(0, Math.min(1, scroll.scrollTop / max)) : 1;
      const screenHeight = Math.max(1, scroll.clientHeight);
      set({
        location: {
          locator: progress.toFixed(6),
          progress,
          label: `${Math.round(progress * 100)}%`,
          readKey: String(Math.floor(scroll.scrollTop / screenHeight)),
        },
      });
    };

    const fit = () => {
      const naturalWidth = pages.reduce((width, page) => Math.max(width, page.offsetWidth), 1);
      const scale = String(Math.max(1, Math.min(naturalWidth, hostRef.current?.clientWidth ?? scroll.clientWidth)) / naturalWidth);
      if (wrapper.style.zoom === scale) return;
      const max = scrollRange(scroll);
      const progress = max > 0 ? scroll.scrollTop / max : 0;
      wrapper.style.zoom = scale;
      scroll.scrollTop = progress * scrollRange(scroll);
    };

    fit();
    if (initial) goTo(initial);
    report();

    let frame = 0;
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(report);
    };
    scroll.addEventListener("scroll", onScroll, { passive: true });
    const resize = new ResizeObserver(() => {
      fit();
      report();
    });
    resize.observe(scroll);

    const step = (direction: number) => scroll.scrollBy({ top: direction * scroll.clientHeight * 0.9, behavior: "smooth" });
    const engine: ReaderEngine = {
      goTo,
      readAloud: { ...readFlowAloud(() => wrapper, scroll, doc.language), ...readAloudHighlight },
      goToHighlight: (highlight) => {
        const mark = root.querySelector<HTMLElement>(`mark.bs-hl[data-id="${CSS.escape(highlight.id)}"]`);
        if (mark) scrollToRect(scroll, mark.getBoundingClientRect(), -scroll.clientHeight / 2);
        else if (highlight.anchor.kind === "text") {
          const offset = resolveAnchor(root.textContent ?? "", highlight.anchor);
          if (offset >= 0) scrollToText(offset);
        }
        set({ activeHighlight: null });
      },
      next: () => step(1),
      prev: () => step(-1),
      clearSelection: () => window.getSelection()?.removeAllRanges(),
      bookmarkTarget: () => {
        const { location } = useReader.getState();
        if (!location) return null;
        return { locator: location.locator, label: location.label, sortKey: location.progress };
      },
    };
    set({ engine });

    return () => {
      cancelAnimationFrame(frame);
      scroll.removeEventListener("scroll", onScroll);
      resize.disconnect();
      if (useReader.getState().engine === engine) set({ engine: null });
    };
  }, [view, set, initial, doc.language, readAloudHighlight]);

  const captureSelection = (selection: Selection, root: HTMLElement) => {
    if (!selection.rangeCount) return;
    const range = selection.getRangeAt(0);
    if (!root.contains(range.commonAncestorContainer)) return;
    const text = range.toString().trim();
    if (!text) return;
    const start = offsetOf(root, range.startContainer, range.startOffset);
    const end = offsetOf(root, range.endContainer, range.endOffset);
    const rect = range.getBoundingClientRect();
    set({
      activeHighlight: null,
      selection: {
        text,
        range: range.cloneRange(),
        anchor: { kind: "text", start, end, quote: quoteFrom(root.textContent ?? "", start, end) },
        locator: `c${start}`,
        label: useReader.getState().location?.label ?? null,
        sortKey: start,
        rect: { x: rect.left, y: rect.top, w: rect.width, h: rect.height },
      },
    });
  };
  useTouchSelection(!!view, () => view?.root, captureSelection);

  const selectionTimer = useRef<number>(0);
  useEffect(() => () => window.clearTimeout(selectionTimer.current), []);
  const onPointerUp = (e: React.PointerEvent) => {
    const target = e.target;
    window.clearTimeout(selectionTimer.current);
    selectionTimer.current = window.setTimeout(() => {
      const root = view?.root;
      const selection = window.getSelection();
      if (!root || !selection) return;
      if (selection.isCollapsed) {
        const mark = target instanceof Element ? target.closest<HTMLElement>("mark.bs-hl") : null;
        const id = mark?.dataset.id;
        const rect = mark?.getBoundingClientRect();
        set({ selection: null, activeHighlight: id && rect ? { id, rect: { x: rect.left, y: rect.top, w: rect.width, h: rect.height } } : null });
        return;
      }
      captureSelection(selection, root);
    }, 0);
  };

  const onLink = useCallback((e: React.MouseEvent) => {
    const link = e.target instanceof Element ? e.target.closest("a[href]") : null;
    if (!link) return;
    e.preventDefault();
    const selection = window.getSelection();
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
      const target = view?.root.querySelector<HTMLElement>(`#${escaped}, a[name="${escaped}"]`);
      const scroll = scrollRef.current;
      if (target && scroll) scrollToRect(scroll, target.getBoundingClientRect(), -16);
    } else if (/^(https?:|mailto:|tel:)/i.test(href)) {
      openUrl(href).catch((err) => {
        console.warn(err);
        toast.error("Could not open link");
      });
    }
  }, [view]);

  if (error) return <EngineError message={error} />;
  return (
    <div className="relative h-full bg-bg-subtle">
      {!view && <div className="absolute inset-0 z-10"><EngineLoading /></div>}
      <div ref={styleRef} aria-hidden />
      <div ref={scrollRef} className="h-full overflow-auto px-3 py-5" onPointerUp={onPointerUp} onClick={onLink} onAuxClick={onLink}>
        <div
          ref={hostRef}
          className="selectable [&_mark]:text-current [&_.bs-hl]:cursor-pointer [&_.bs-hl]:rounded-xs [&_.bs-hl]:bg-[var(--hl)] [&_.bs-search]:bg-[color-mix(in_srgb,var(--accent)_35%,transparent)]"
        />
      </div>
    </div>
  );
}
