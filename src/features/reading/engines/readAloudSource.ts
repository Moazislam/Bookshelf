import { useEffect, useMemo } from "react";
import type { ReadAloudPage } from "@/features/readAloud/playback";
import { hasSpeechText } from "@/features/readAloud/sentences";
import type { PendingSelection } from "../store";

const HIGHLIGHT = "bookshelf-read-aloud";
const HIGHLIGHT_COLOR = "#41bdd781";
const IGNORED = "script, style, template, noscript, svg, rt, rp, [hidden], [aria-hidden='true']";
const BLOCK =
  "address, article, aside, blockquote, dd, div, dl, dt, figcaption, figure, footer, h1, h2, h3, h4, h5, h6, header, hr, li, main, nav, ol, p, pre, section, table, td, th, ul";
const preparedDocuments = new WeakSet<Document>();

interface TextRun {
  node: Text;
  offset: number;
  start: number;
  text: string;
}

interface DomSource {
  roots: () => readonly Element[];
  viewport: HTMLElement;
  language?: string | null;
  pdf?: boolean;
  selection?: Range;
  startAt?: Range;
  startVisible?: boolean;
  reveal?: (range: Range) => void;
}

interface IndexedText {
  text: string;
  runs: TextRun[];
  roots: readonly Element[];
}

function indexText(roots: readonly Element[], pdf?: boolean): IndexedText {
  const runs: TextRun[] = [];
  const parts: string[] = [];
  let length = 0;
  let separator = "";
  const append = (value: string) => {
    parts.push(value);
    length += value.length;
  };
  const visit = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const textNode = node as Text;
      // Drop whitespace between blocks consistently, even when Find wraps
      // part of a text node in a new element.
      const text = !length || separator ? textNode.data.trimStart() : textNode.data;
      if (!text) return;
      if (length && separator) append(separator);
      separator = "";
      runs.push({ node: textNode, offset: textNode.length - text.length, start: length, text });
      append(text);
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      const element = node as Element;
      if (element.matches(IGNORED) || (element as HTMLElement).style?.display === "none") return;
      if (element.localName === "br") {
        separator ||= pdf ? " " : "\n";
        return;
      }
      const block = !pdf && element.matches(BLOCK);
      if (block) separator = "\n\n";
      for (const child of element.childNodes) visit(child);
      if (block) separator = "\n\n";
    }
  };
  for (const root of roots) {
    separator = "\n\n";
    visit(root);
  }
  return { text: parts.join(""), runs, roots };
}

function rangesForOffsets(runs: TextRun[], start: number, end: number) {
  let low = 0;
  let high = runs.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    const run = runs[middle];
    if (run.start + run.text.length <= start) low = middle + 1;
    else high = middle;
  }

  const ranges: Range[] = [];
  for (let i = low; i < runs.length && runs[i].start < end; i++) {
    const { node, offset, start: runStart, text } = runs[i];
    if (!node.isConnected || node.data.slice(offset, offset + text.length) !== text) return null;
    const range = node.ownerDocument.createRange();
    range.setStart(node, offset + Math.max(0, start - runStart));
    range.setEnd(node, offset + Math.min(text.length, end - runStart));
    if (!range.collapsed) ranges.push(range);
  }
  return ranges;
}

function firstTextRect(range: Range) {
  return [...range.getClientRects()].find((rect) => rect.width > 0 && rect.height > 0);
}

function hostRect(rect: DOMRect, doc: Document) {
  const frame = doc.defaultView?.frameElement?.getBoundingClientRect();
  return new DOMRect(rect.x + (frame?.left ?? 0), rect.y + (frame?.top ?? 0), rect.width, rect.height);
}

function viewportRect(viewport: HTMLElement) {
  const rect = viewport.getBoundingClientRect();
  return new DOMRect(rect.left + viewport.clientLeft, rect.top + viewport.clientTop, viewport.clientWidth, viewport.clientHeight);
}

function intersects(rect: DOMRect, viewport: DOMRect) {
  return rect.bottom > viewport.top && rect.top < viewport.bottom && rect.right > viewport.left && rect.left < viewport.right;
}

export function readAloudRangeIsVisible(range: Range, viewport: HTMLElement) {
  const rect = firstTextRect(range);
  return !!rect && intersects(hostRect(rect, range.startContainer.ownerDocument!), viewportRect(viewport));
}

export function waitForReadAloudElement<T>(viewport: HTMLElement, find: () => T | null, signal: AbortSignal, displayed?: Promise<void>) {
  const current = signal.aborted ? null : find();
  if (signal.aborted || (current && !displayed)) {
    void displayed?.catch(() => {});
    return Promise.resolve(current);
  }
  return new Promise<T | null>((resolve) => {
    let ready = !displayed;
    const finish = (value: T | null) => {
      observer.disconnect();
      window.clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
      resolve(value);
    };
    const cancel = () => finish(null);
    const check = () => {
      if (!ready || signal.aborted) return;
      const value = find();
      if (value) finish(value);
    };
    const observer = new MutationObserver(check);
    const timer = window.setTimeout(cancel, 8000);
    observer.observe(viewport, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-read-aloud-ready"] });
    signal.addEventListener("abort", cancel, { once: true });
    void displayed?.then(() => {
      ready = true;
      check();
    }, cancel);
  });
}

function firstVisibleOffset(runs: TextRun[], viewport: HTMLElement) {
  const box = viewportRect(viewport);
  for (const { node, offset, start, text } of runs) {
    if (!text.trim()) continue;
    const range = node.ownerDocument.createRange();
    range.setStart(node, offset);
    range.setEnd(node, offset + text.length);
    if (!intersects(hostRect(range.getBoundingClientRect(), node.ownerDocument), box)) continue;

    // A single plain-text node can span the whole book. Use a binary search for
    // the first visible line within that node.
    let low = offset;
    let high = offset + text.length - 1;
    range.setStart(node, offset);
    while (low < high) {
      const middle = (low + high) >>> 1;
      range.setEnd(node, middle + 1);
      if (hostRect(range.getBoundingClientRect(), node.ownerDocument).bottom > box.top) high = middle;
      else low = middle + 1;
    }
    return start + low - offset;
  }
  return 0;
}

function offsetAt(runs: TextRun[], range: Range, atStart = true) {
  const point = range.cloneRange();
  point.collapse(atStart);
  for (const { node, offset, start, text } of runs) {
    if (node === point.startContainer) return start + Math.min(text.length, Math.max(0, point.startOffset - offset));
    if (point.comparePoint(node, offset) > 0) return start;
    if (point.comparePoint(node, offset + text.length) >= 0) return start + text.length;
  }
  const last = runs.at(-1);
  return last ? last.start + last.text.length : 0;
}

const REVEAL_MARGIN = 12;

export function revealReadAloudRange(range: Range, viewport: HTMLElement) {
  const rects = [...range.getClientRects()].filter((rect) => rect.width > 0 && rect.height > 0);
  if (!rects.length) return;
  const doc = range.startContainer.ownerDocument!;
  const text = hostRect(rects[0], doc);
  // A sentence can wrap: keep its last line in view too, not just the first.
  const bottom = Math.max(...rects.map((rect) => hostRect(rect, doc).bottom));
  const box = viewportRect(viewport);
  const fitsVertically = text.top >= box.top && bottom <= box.bottom;
  if (fitsVertically && text.left >= box.left && text.right <= box.right) return;
  // Below the view: centre the whole sentence, or start at its first line when it is taller than the view.
  // Cut off at the top: scroll up just enough. Centring there can jump a short document to its start.
  const room = Math.max(0, (box.height - (bottom - text.top)) / 2);
  const top = fitsVertically ? 0 : text.top - box.top - (text.top < box.top ? Math.min(REVEAL_MARGIN, room) : room);
  viewport.scrollBy({
    top,
    left: text.left < box.left || text.right > box.right ? text.left - box.left - (box.width - text.width) / 2 : 0,
    behavior: "instant",
  });
}

const domPages = new WeakMap<
  ReadAloudPage,
  {
    viewport: HTMLElement;
    roots: () => readonly Element[];
    ranges: (start: number, end: number, roots: readonly Element[], refresh: boolean) => Range[];
    reveal: (range: Range) => void;
  }
>();

function sameRoots(first: readonly Element[], second: readonly Element[]) {
  return first.length === second.length && first.every((root, i) => root === second[i]);
}

export function createDomReadAloudPage({
  roots,
  viewport,
  language,
  pdf,
  selection,
  startAt,
  startVisible,
  reveal,
}: DomSource): ReadAloudPage | null {
  const connectedRoots = () => roots().filter((root) => root.isConnected);
  let index = indexText(connectedRoots(), pdf);
  if (selection && !index.roots.some((root) => selection.intersectsNode(root))) return null;
  const indexedText = index.text;
  // A DOM Range collapses when Find rebuilds its underlying nodes. Keep the
  // selected offsets so the highlight can be reconstructed on the new nodes.
  const selectionStart = selection ? offsetAt(index.runs, selection) : 0;
  const text = selection ? indexedText.slice(selectionStart, offsetAt(index.runs, selection, false)) : indexedText;
  if (!hasSpeechText(text)) return null;
  const page: ReadAloudPage = {
    text,
    language,
    start: startAt ? offsetAt(index.runs, startAt) : startVisible ? firstVisibleOffset(index.runs, viewport) : undefined,
  };
  domPages.set(page, {
    viewport,
    roots: connectedRoots,
    ranges: (start, end, currentRoots, refresh) => {
      if (refresh || !sameRoots(currentRoots, index.roots)) {
        index = indexText(currentRoots, pdf);
      }
      // Search and annotations may rewrap text while speech continues.
      if (index.text !== indexedText) return [];
      const ranges = rangesForOffsets(index.runs, selectionStart + start, selectionStart + end);
      if (ranges) return ranges;
      index = indexText(currentRoots, pdf);
      return index.text === indexedText ? (rangesForOffsets(index.runs, selectionStart + start, selectionStart + end) ?? []) : [];
    },
    reveal: reveal ?? ((range) => revealReadAloudRange(range, viewport)),
  });
  return page;
}

export function readAloudSelection(selection: PendingSelection, source: Omit<DomSource, "selection">): ReadAloudPage {
  const range = selection.range;
  if (range && !range.collapsed && range.startContainer.isConnected) {
    const page = createDomReadAloudPage({ ...source, selection: range });
    if (page) return page;
  }
  return { text: selection.text, language: source.language };
}

export function readFlowAloud(root: () => Element | null | undefined, viewport: HTMLElement, language: string | null) {
  const roots = () => {
    const element = root();
    return element ? [element] : [];
  };
  return {
    getCurrentPage: async (signal: AbortSignal) =>
      signal.aborted ? null : createDomReadAloudPage({ roots, viewport, language, startVisible: true }),
    getSelection: (selection: PendingSelection) => readAloudSelection(selection, { roots, viewport, language }),
  };
}

function highlightApi(doc: Document) {
  const view = doc.defaultView as (Window & typeof globalThis) | null;
  if (!view?.CSS?.highlights || !view.Highlight) return;
  return { Highlight: view.Highlight, registry: view.CSS.highlights };
}

function nativePaint(ranges: Range[], doc: Document) {
  const api = highlightApi(doc);
  if (!api) return;
  if (!preparedDocuments.has(doc)) {
    const style = doc.createElement("style");
    style.textContent = `::highlight(${HIGHLIGHT}) { background-color: ${HIGHLIGHT_COLOR}; }
      .textLayer ::highlight(${HIGHLIGHT}) { color: transparent; }`;
    doc.head.append(style);
    preparedDocuments.add(doc);
  }
  const highlight = new api.Highlight(...ranges);
  // PDF's active Find match has priority 1.
  highlight.priority = 2;
  const { registry } = api;
  registry.set(HIGHLIGHT, highlight);
  return () => {
    if (registry.get(HIGHLIGHT) === highlight) registry.delete(HIGHLIGHT);
  };
}

function fallbackPaint(ranges: Range[], viewport: HTMLElement) {
  const layer = viewport.ownerDocument.createElement("div");
  layer.setAttribute("aria-hidden", "true");
  layer.style.cssText = "position:fixed;pointer-events:none;inset:0;z-index:9";
  const box = viewportRect(viewport);
  for (const range of ranges) {
    for (const rect of range.getClientRects()) {
      const text = hostRect(rect, range.startContainer.ownerDocument!);
      const left = Math.max(box.left, text.left);
      const top = Math.max(box.top, text.top);
      const right = Math.min(box.right, text.right);
      const bottom = Math.min(box.bottom, text.bottom);
      if (right <= left || bottom <= top) continue;
      const mark = viewport.ownerDocument.createElement("div");
      mark.style.cssText = `position:absolute;left:${left}px;top:${top}px;width:${right - left}px;height:${bottom - top}px;background:${HIGHLIGHT_COLOR}`;
      layer.append(mark);
    }
  }
  viewport.ownerDocument.body.append(layer);
  return () => layer.remove();
}

export function useReadAloudHighlight() {
  const controller = useMemo(() => {
    let clear = () => {};
    return {
      clearHighlight: () => {
        clear();
      },
      highlight: (page: ReadAloudPage, start: number, end: number) => {
        clear();
        const source = domPages.get(page);
        if (!source) return;
        const { viewport } = source;
        const view = viewport.ownerDocument.defaultView!;
        let roots = source.roots();
        let stopWatchingGeometry = () => {};
        let removePaint: (() => void) | undefined;
        let frame = 0;
        let refresh = false;
        let reveal = true;
        const update = () => {
          frame = 0;
          if (!viewport.isConnected) return;
          const currentRoots = source.roots();
          if (!sameRoots(roots, currentRoots)) {
            roots = currentRoots;
            watchRoots();
          }
          removePaint?.();
          const ranges = source.ranges(start, end, roots, refresh);
          refresh = false;
          const first = ranges[0];
          if (!first) return;
          if (reveal) {
            source.reveal(first);
            reveal = false;
          }
          removePaint = nativePaint(ranges, first.startContainer.ownerDocument!) ?? fallbackPaint(ranges, viewport);
        };
        const schedule = () => {
          if (!frame) frame = view.requestAnimationFrame(update);
        };
        const observer = new MutationObserver((changes) => {
          refresh ||= changes.some(({ target, type }) => type !== "attributes" && roots.some((root) => root.contains(target)));
          schedule();
        });
        const watchRoots = () => {
          observer.disconnect();
          stopWatchingGeometry();
          const doc = roots[0]?.ownerDocument ?? viewport.ownerDocument;
          const needsFallback = !highlightApi(doc);
          const options = {
            childList: true,
            subtree: true,
            characterData: true,
            ...(needsFallback && { attributeFilter: ["class", "style"] }),
          };
          observer.observe(viewport, options);
          // The host's observer sees EPUB iframe replacement, but not edits inside it.
          for (const root of roots) {
            if (!viewport.contains(root)) observer.observe(root, options);
          }
          if (!needsFallback) return;
          const frameView = doc !== viewport.ownerDocument ? doc.defaultView : null;
          const resize = typeof ResizeObserver === "function" ? new ResizeObserver(schedule) : undefined;
          resize?.observe(viewport);
          if (frameView?.frameElement) resize?.observe(frameView.frameElement);
          view.addEventListener("scroll", schedule, true);
          view.addEventListener("resize", schedule);
          frameView?.addEventListener("scroll", schedule, true);
          stopWatchingGeometry = () => {
            resize?.disconnect();
            view.removeEventListener("scroll", schedule, true);
            view.removeEventListener("resize", schedule);
            frameView?.removeEventListener("scroll", schedule, true);
          };
        };
        clear = () => {
          observer.disconnect();
          stopWatchingGeometry();
          view.cancelAnimationFrame(frame);
          removePaint?.();
          clear = () => {};
        };
        watchRoots();
        update();
      },
    };
  }, []);
  useEffect(() => controller.clearHighlight, [controller]);
  return controller;
}
