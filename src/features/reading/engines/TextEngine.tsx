import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { marked } from "marked";
import DOMPurify from "dompurify";
import { api } from "@/services/api";
import { useReader, locateQuote, paintMark, quoteFrom } from "../store";
import { useTouchSelection } from "../useTouchSelection";
import { EngineError, EngineLoading, readingTextStyle, useReadingPalette, useTypography } from "./common";
import type { Document } from "@/types";
import { charRect, markFindMatches, offsetOf, wrapRange } from "./domText";
import { readFlowAloud, useReadAloudHighlight } from "./readAloudSource";
import { readingLanguage } from "./readingLanguage";

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export function TextEngine({ doc, initial }: { doc: Document; initial: string | null }) {
  const set = useReader((s) => s.set);
  const highlights = useReader((s) => s.highlights);
  const findQuery = useReader((s) => s.findQuery);
  const active = useReader((s) => s.activeHighlight);
  const typo = useTypography();
  const pal = useReadingPalette(typo.theme);
  const [source, setSource] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const restored = useRef(false);
  const lastOffset = useRef(0);
  // How far below the top of the viewport the character at lastOffset is drawn, once measured.
  const lastOffsetTop = useRef<number | null>(null);
  const readAloudHighlight = useReadAloudHighlight();

  useEffect(() => {
    let alive = true;
    api
      .readTextDocument(doc.id)
      .then((t) => alive && setSource(t))
      .catch((e) => alive && setError(typeof e === "string" ? e : (e?.message ?? "Could not read file")));
    return () => {
      alive = false;
    };
  }, [doc.id]);

  const html = useMemo(() => {
    if (source === null) return "";
    if (doc.format === "md") return DOMPurify.sanitize(marked.parse(source, { async: false, gfm: true }) as string);
    return `<div dir="auto" style="white-space:pre-wrap;unicode-bidi:plaintext">${escapeHtml(source)}</div>`;
  }, [source, doc.format]);

  // Build TOC from markdown headings.
  useEffect(() => {
    const root = contentRef.current;
    if (!root || !html) return;
    const heads = [...root.querySelectorAll("h1,h2,h3")];
    set({
      toc: heads.map((h) => ({ label: h.textContent ?? "", locator: `c${offsetOf(root, h, 0)}`, children: [] })),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [html]);

  // Render content + highlight / find marks.
  useLayoutEffect(() => {
    const root = contentRef.current;
    if (!root || source === null) return;
    const scrollTop = scrollRef.current?.scrollTop ?? 0;
    root.innerHTML = html;
    // Respect explicit Markdown direction and resolve mixed-language blocks independently.
    for (const block of root.querySelectorAll("p, li, h1, h2, h3, h4, h5, h6, td, th, blockquote")) {
      if (block.closest("[dir]") === root) block.setAttribute("dir", "auto");
    }
    const full = root.textContent ?? "";
    for (const h of highlights) {
      if (h.anchor.kind !== "text") continue;
      let { start, end } = h.anchor;
      if (full.slice(start, end) !== h.anchor.quote.exact) {
        const found = locateQuote(full, h.anchor.quote, start);
        if (found < 0) continue;
        start = found;
        end = found + h.anchor.quote.exact.length;
      }
      wrapRange(root, start, end, () => {
        const m = document.createElement("mark");
        m.className = "bs-hl";
        paintMark(m, h.color);
        m.dataset.id = h.id;
        if (active?.id === h.id) m.style.outline = "2px solid var(--accent)";
        return m;
      });
    }
    markFindMatches(root, findQuery);
    if (scrollRef.current) scrollRef.current.scrollTop = scrollTop;
  }, [html, highlights, findQuery, active?.id, source]);

  const scrollToOffset = useCallback((offset: number, smooth = false) => {
    const root = contentRef.current,
      sc = scrollRef.current;
    if (!root || !sc) return;
    const rect = charRect(root, offset);
    if (!rect) return;
    const top = sc.scrollTop + rect.top - sc.getBoundingClientRect().top - 40;
    sc.scrollTo({ top: Math.max(0, top), behavior: smooth ? "smooth" : "auto" });
  }, []);

  const report = useCallback(() => {
    const sc = scrollRef.current,
      root = contentRef.current;
    if (!sc || !root) return;
    const b = sc.getBoundingClientRect();
    const cr = root.getBoundingClientRect();
    const caret = (document as unknown as { caretRangeFromPoint?: (x: number, y: number) => Range | null }).caretRangeFromPoint?.(
      cr.left + 4,
      Math.max(b.top + 8, cr.top + 2),
    );
    let offset = lastOffset.current;
    if (caret && root.contains(caret.startContainer)) offset = offsetOf(root, caret.startContainer, caret.startOffset);
    lastOffset.current = offset;
    const at = charRect(root, offset);
    lastOffsetTop.current = at ? at.top - b.top : null;
    const max = sc.scrollHeight - sc.clientHeight;
    const progress = max > 0 ? sc.scrollTop / max : 1;
    const screen = Math.floor(sc.scrollTop / Math.max(1, sc.clientHeight));
    const total = Math.max(1, Math.ceil(sc.scrollHeight / Math.max(1, sc.clientHeight)));
    set({
      location: {
        locator: `c${offset}`,
        progress,
        label: `${Math.round(progress * 100)}%`,
        page: screen + 1,
        total,
        readKey: String(screen),
      },
    });
  }, [set]);

  useEffect(() => {
    const sc = scrollRef.current;
    if (!sc) return;
    let raf = 0;
    const on = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(report);
    };
    sc.addEventListener("scroll", on, { passive: true });
    return () => sc.removeEventListener("scroll", on);
  }, [report, source]);

  // A new font size, line height, line length or window width reflows the text under the same
  // scrollTop. Scroll the first visible character back to where it was before the reflow.
  useEffect(() => {
    const sc = scrollRef.current,
      root = contentRef.current;
    if (!sc || !root) return;
    const resize = new ResizeObserver(() => {
      const top = lastOffsetTop.current;
      const rect = top === null ? null : charRect(root, lastOffset.current);
      if (rect && top !== null) sc.scrollTop += rect.top - sc.getBoundingClientRect().top - top;
    });
    resize.observe(root);
    return () => resize.disconnect();
  }, [source]);

  // Locators: "c123" = offset into rendered text; plain numbers = offset into the source file (search hits).
  const resolve = useCallback(
    (loc: string): number => {
      if (loc.startsWith("c")) return Number(loc.slice(1)) || 0;
      const n = Number(loc) || 0;
      if (doc.format === "txt" || !source) return n;
      const renderedLen = contentRef.current?.textContent?.length ?? source.length;
      return Math.round((n / Math.max(1, source.length)) * renderedLen);
    },
    [doc.format, source],
  );

  useEffect(() => {
    if (source === null || restored.current) return;
    restored.current = true;
    requestAnimationFrame(() => {
      if (initial) scrollToOffset(resolve(initial));
      report();
    });
  }, [source, initial, scrollToOffset, resolve, report]);

  useEffect(() => {
    const viewport = scrollRef.current;
    if (source === null || !viewport) return;
    set({
      engine: {
        readAloud: { ...readFlowAloud(() => contentRef.current, viewport, doc.language), ...readAloudHighlight },
        goTo: (loc) => {
          scrollToOffset(resolve(loc));
          // If a find query is active, jump to the nearest match after the target.
          setTimeout(() => {
            const marks = contentRef.current?.querySelectorAll<HTMLElement>("mark.bs-search");
            const sc = scrollRef.current;
            if (marks?.length && sc) {
              const top = sc.getBoundingClientRect().top;
              const next = [...marks].find((m) => m.getBoundingClientRect().top >= top - 5) ?? marks[0];
              next.scrollIntoView({ block: "center" });
            }
          }, 30);
        },
        goToHighlight: (h) => {
          const el = contentRef.current?.querySelector<HTMLElement>(`mark[data-id="${h.id}"]`);
          if (el) el.scrollIntoView({ block: "center" });
          else if (h.anchor.kind === "text") scrollToOffset(h.anchor.start);
          set({ activeHighlight: null });
        },
        next: () => scrollRef.current?.scrollBy({ top: scrollRef.current.clientHeight * 0.9, behavior: "smooth" }),
        prev: () => scrollRef.current?.scrollBy({ top: -scrollRef.current.clientHeight * 0.9, behavior: "smooth" }),
        clearSelection: () => window.getSelection()?.removeAllRanges(),
        bookmarkTarget: () => {
          const loc = useReader.getState().location;
          const root = contentRef.current;
          const snippet = (root?.textContent ?? "")
            .slice(lastOffset.current, lastOffset.current + 48)
            .trim()
            .replace(/\s+/g, " ");
          return {
            locator: `c${lastOffset.current}`,
            label: snippet ? `“${snippet}…”` : (loc?.label ?? "Bookmark"),
            sortKey: lastOffset.current,
          };
        },
      },
    });
  }, [source, set, scrollToOffset, resolve, doc.language, readAloudHighlight]);

  const captureSelection = useCallback(
    (sel: Selection, root: HTMLElement) => {
      const range = sel.getRangeAt(0);
      if (!root.contains(range.commonAncestorContainer)) return;
      const raw = range.toString();
      if (!raw.trim()) return;
      const start = offsetOf(root, range.startContainer, range.startOffset);
      const end = start + raw.length;
      const full = root.textContent ?? "";
      const b = range.getBoundingClientRect();
      const heading = [...root.querySelectorAll("h1,h2,h3")].filter((h) => offsetOf(root, h, 0) <= start).pop()?.textContent ?? null;
      set({
        activeHighlight: null,
        selection: {
          text: raw.trim(),
          range: range.cloneRange(),
          anchor: { kind: "text", start, end, quote: quoteFrom(full, start, end) },
          locator: `c${start}`,
          label: heading,
          sortKey: start,
          rect: { x: b.left, y: b.top, w: b.width, h: b.height },
        },
      });
    },
    [set],
  );

  useTouchSelection(true, () => contentRef.current, captureSelection);

  const onMouseUp = (e: React.MouseEvent) => {
    setTimeout(() => {
      const root = contentRef.current;
      const sel = window.getSelection();
      if (!root || !sel) return;
      if (sel.isCollapsed) {
        const mark = (e.target as HTMLElement).closest<HTMLElement>("mark.bs-hl");
        if (mark?.dataset.id) {
          const b = mark.getBoundingClientRect();
          set({ activeHighlight: { id: mark.dataset.id, rect: { x: b.left, y: b.top, w: b.width, h: b.height } }, selection: null });
        } else set({ selection: null, activeHighlight: null });
        return;
      }
      captureSelection(sel, root);
    }, 0);
  };

  if (error) return <EngineError message={error} />;
  if (source === null) return <EngineLoading />;

  return (
    <div
      ref={scrollRef}
      dir="ltr"
      className="h-full overflow-y-auto motion-safe:transition-colors"
      style={{ background: pal.bg, color: pal.fg }}
      onMouseUp={onMouseUp}
    >
      <div className="px-4 py-14 md:px-8">
        <div
          ref={contentRef}
          dir="auto"
          lang={readingLanguage(doc.language)}
          data-align={typo.align}
          className="prose-reader reader-prose selectable mx-auto"
          style={{
            ...readingTextStyle(typo),
            textAlign: typo.align === "left" ? "start" : typo.align,
            ["--accent" as string]: pal.link,
            ["--fg-muted" as string]: pal.muted,
            ["--bg-subtle" as string]: `color-mix(in srgb, ${pal.bg} 92%, ${pal.fg})`,
          }}
        />
      </div>
    </div>
  );
}
