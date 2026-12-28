function textNodes(root: Node): Text[] {
  const out: Text[] = [];
  const w = root.ownerDocument!.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (w.nextNode()) out.push(w.currentNode as Text);
  return out;
}

/** Wrap [start,end) (offsets into root.textContent) in <mark> elements. */
export function wrapRange(root: HTMLElement, start: number, end: number, make: () => HTMLElement) {
  let pos = 0;
  for (const node of textNodes(root)) {
    const len = node.data.length;
    const s = Math.max(start, pos),
      e = Math.min(end, pos + len);
    if (s < e) {
      let target = node;
      if (s > pos) target = target.splitText(s - pos);
      if (e < pos + len) target.splitText(e - s);
      const mark = make();
      target.parentNode!.insertBefore(mark, target);
      mark.appendChild(target);
    }
    pos += len;
    if (pos >= end) break;
  }
}

export function offsetOf(root: HTMLElement, node: Node, offset: number) {
  const r = root.ownerDocument.createRange();
  r.setStart(root, 0);
  r.setEnd(node, offset);
  return r.toString().length;
}

/**
 * The point before the character at `target`. An offset where one text node ends and the next
 * begins resolves to the start of the next node, so measuring from it lands on that character
 * rather than after the end of the previous paragraph. The end of the text is the end of the last node.
 */
export function pointFromOffset(root: HTMLElement, target: number): { node: Text; offset: number } | null {
  let pos = 0;
  let last: Text | null = null;
  for (const node of textNodes(root)) {
    if (pos + node.data.length > target) return { node, offset: Math.max(0, target - pos) };
    pos += node.data.length;
    last = node;
  }
  return last && target === pos ? { node: last, offset: last.data.length } : null;
}

/** Where the character at `offset` is drawn, or null when it has no box (whitespace between blocks). */
export function charRect(root: HTMLElement, offset: number): DOMRect | null {
  const point = pointFromOffset(root, offset);
  if (!point) return null;
  const range = root.ownerDocument.createRange();
  range.setStart(point.node, point.offset);
  range.setEnd(point.node, Math.min(point.node.data.length, point.offset + 1));
  const rect = range.getBoundingClientRect();
  return rect.width || rect.height ? rect : null;
}

/** The text offset of the caret position at a point in root's document, where the browser can tell. */
export function offsetAtPoint(root: HTMLElement, x: number, y: number): number | null {
  const doc = root.ownerDocument as Document & { caretRangeFromPoint?: (x: number, y: number) => Range | null };
  const caret = doc.caretRangeFromPoint?.(x, y);
  return caret && root.contains(caret.startContainer) ? offsetOf(root, caret.startContainer, caret.startOffset) : null;
}

/**
 * Lowercase without changing the length, so indices still line up with the original text.
 * A character whose lowercase form is longer (Turkish "İ" becomes "i" plus a dot) is kept as is.
 */
export function foldCase(text: string) {
  let out = "";
  for (const ch of text) {
    const lower = ch.toLowerCase();
    out += lower.length === ch.length ? lower : ch;
  }
  return out;
}

export function markFindMatches(root: HTMLElement, findQuery: string) {
  const q = foldCase(findQuery.trim());
  if (q.length >= 2) {
    const lower = foldCase(root.textContent ?? "");
    const hits: number[] = [];
    for (let i = lower.indexOf(q); i !== -1 && hits.length < 500; i = lower.indexOf(q, i + q.length)) hits.push(i);
    for (const i of hits.reverse())
      wrapRange(root, i, i + q.length, () => Object.assign(root.ownerDocument.createElement("mark"), { className: "bs-search" }));
  }
}
