import { useLayoutEffect, useState, type RefObject } from "react";
import type { PdfFindMatch } from "./findMatches";

const FIND = "bookshelf-pdf-find";
const CURRENT = "bookshelf-pdf-find-current";
const revealedMatches = new WeakSet<PdfFindMatch>();

export function markPdfFindRevealed(match: PdfFindMatch) {
  revealedMatches.add(match);
}

interface FindRect {
  x: number;
  y: number;
  width: number;
  height: number;
  current: boolean;
}

function rangesForMatch(divs: readonly HTMLElement[], { start, end, unpositioned }: PdfFindMatch) {
  const ranges: Range[] = [];
  if (unpositioned) return ranges;
  for (let item = start.item; item <= end.item; item++) {
    const node = divs[item]?.firstChild;
    if (!(node instanceof Text) || !node.isConnected) continue;
    const from = item === start.item ? start.offset : 0;
    const to = item === end.item ? end.offset : node.length;
    if (from >= to || to > node.length) continue;
    const range = document.createRange();
    range.setStart(node, from);
    range.setEnd(node, to);
    ranges.push(range);
  }
  return ranges;
}

function nativeHighlight(name: typeof FIND | typeof CURRENT) {
  if (typeof CSS === "undefined" || !CSS.highlights || typeof Highlight === "undefined") return;
  const existing = CSS.highlights.get(name);
  if (existing) return existing;
  const highlight = new Highlight();
  highlight.priority = name === CURRENT ? 1 : 0;
  CSS.highlights.set(name, highlight);
  return highlight;
}

function paintMatches(name: typeof FIND | typeof CURRENT, divs: readonly HTMLElement[] | undefined, matches: readonly PdfFindMatch[] | undefined) {
  if (!divs || !matches?.length) return;
  const highlight = nativeHighlight(name);
  if (!highlight) return;
  const ranges = matches.flatMap((match) => rangesForMatch(divs, match));
  for (const range of ranges) highlight.add(range);
  return () => {
    for (const range of ranges) highlight.delete(range);
  };
}

export function usePdfFindHighlights({ divs, matches, active, pageRef, scrollRef, rotation, previewing }: {
  divs?: readonly HTMLElement[];
  matches?: readonly PdfFindMatch[];
  active?: PdfFindMatch;
  pageRef: RefObject<HTMLDivElement | null>;
  scrollRef: RefObject<HTMLDivElement | null>;
  rotation: number;
  previewing: boolean;
}) {
  const [fallback, setFallback] = useState<{
    matches: typeof matches;
    active: typeof active;
    rects: FindRect[];
  }>();

  useLayoutEffect(() => paintMatches(FIND, divs, matches), [divs, matches]);
  useLayoutEffect(() => paintMatches(CURRENT, divs, active ? [active] : undefined), [divs, active]);

  useLayoutEffect(() => {
    const page = pageRef.current;
    const scroll = scrollRef.current;
    if (!divs || !page || !scroll || previewing || (!matches?.length && !active)) return;
    const useFallback = !nativeHighlight(FIND);
    const reveal = !!active && !revealedMatches.has(active);
    if (!useFallback && !reveal) return;

    // Wait for the new page/spread position to commit before measuring the ranges.
    const frame = requestAnimationFrame(() => {
      const activeRanges = active ? rangesForMatch(divs, active) : [];
      if (useFallback) {
        const box = page.getBoundingClientRect();
        if (box.width && box.height) {
          const toRects = (ranges: Range[], current: boolean): FindRect[] => ranges.flatMap((range) =>
            Array.from(range.getClientRects()).map((rect) => ({
              x: (rect.left - box.left) / box.width,
              y: (rect.top - box.top) / box.height,
              width: rect.width / box.width,
              height: rect.height / box.height,
              current,
            })),
          );
          const others = matches?.flatMap((match) => match.start === active?.start ? [] : rangesForMatch(divs, match)) ?? [];
          setFallback({ matches, active, rects: [...toRects(others, false), ...toRects(activeRanges, true)] });
        }
      }
      if (!active || !reveal || revealedMatches.has(active)) return;
      const rect = activeRanges[0]?.getBoundingClientRect();
      if (!rect?.width || !rect.height) return;
      markPdfFindRevealed(active);
      const viewport = scroll.getBoundingClientRect();
      const visible = rect.left >= viewport.left && rect.right <= viewport.left + scroll.clientWidth &&
        rect.top >= viewport.top && rect.bottom <= viewport.top + scroll.clientHeight;
      if (!visible) {
        scroll.scrollTo({
          left: scroll.scrollLeft + rect.left - viewport.left + (rect.width - scroll.clientWidth) / 2,
          top: scroll.scrollTop + rect.top - viewport.top + (rect.height - scroll.clientHeight) / 2,
          behavior: "auto",
        });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [divs, matches, active, pageRef, scrollRef, rotation, previewing]);

  return fallback && fallback.matches === matches && fallback.active === active ? fallback.rects : undefined;
}
