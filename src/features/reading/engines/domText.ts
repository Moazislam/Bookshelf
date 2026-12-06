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
    const s = Math.max(start, pos), e = Math.min(end, pos + len);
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

export function pointFromOffset(root: HTMLElement, target: number): { node: Text; offset: number } | null {
  let pos = 0;
  for (const node of textNodes(root)) {
    if (pos + node.data.length >= target) return { node, offset: Math.max(0, target - pos) };
    pos += node.data.length;
  }
  return null;
}

export function markFindMatches(root: HTMLElement, findQuery: string) {
  const q = findQuery.trim().toLowerCase();
  if (q.length >= 2) {
    const lower = (root.textContent ?? "").toLowerCase();
    const hits: number[] = [];
    for (let i = lower.indexOf(q); i !== -1 && hits.length < 500; i = lower.indexOf(q, i + q.length)) hits.push(i);
    for (const i of hits.reverse()) wrapRange(root, i, i + q.length, () => Object.assign(root.ownerDocument.createElement("mark"), { className: "bs-search" }));
  }
}
