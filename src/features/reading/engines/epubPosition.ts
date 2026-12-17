import { EpubCFI, type Contents, type Rendition } from "epubjs";

/**
 * A one-character range at the first visible character at or after `range`'s start.
 * A saved page start is often the space that ends a line, which the browser draws at the
 * end of the line, on the page before. Measuring the next visible character avoids that.
 */
export function firstVisibleCharacter(range: Range): Range | null {
  const doc = range.startContainer.ownerDocument;
  if (!doc) return null;
  const root = doc.body ?? doc.documentElement;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node: Text | null;
  let offset: number;
  const start = range.startContainer;
  if (start.nodeType === Node.TEXT_NODE) {
    node = start as Text;
    offset = range.startOffset;
    walker.currentNode = node;
  } else {
    // An element boundary: begin at the first text node inside the child at that offset, or after it.
    const child = start.childNodes[range.startOffset] ?? null;
    walker.currentNode = child ?? start;
    node = child?.nodeType === Node.TEXT_NODE ? (child as Text) : (walker.nextNode() as Text | null);
    offset = 0;
  }
  for (let hops = 0; node && hops < 50; hops++) {
    const text = node.data;
    while (offset < text.length && /\s/.test(text[offset])) offset++;
    if (offset < text.length) {
      const out = doc.createRange();
      out.setStart(node, offset);
      out.setEnd(node, offset + 1);
      return out;
    }
    node = walker.nextNode() as Text | null;
    offset = 0;
  }
  return null;
}

interface EpubView {
  section?: { index: number };
  contents?: Contents;
  element: HTMLElement;
}

interface EpubManager {
  views: { all: () => EpubView[] };
  layout: { delta: number; name?: string };
  container: HTMLElement;
  settings: { direction?: string; axis?: string };
  scrollTo: (x: number, y: number, silent?: boolean) => void;
}

const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

/**
 * epub.js picks a page for a CFI before the chapter has settled: during a resize the chapter
 * has no width yet and lands on its first page, and late fonts or styles reflow the columns.
 * Once fonts and layout have settled, scroll to the page that really holds the CFI.
 * Paginated, left-to-right horizontal reflowable books only; others are left to epub.js.
 */
export async function settleOnCfi(rendition: Rendition, cfi: string, stillWanted: () => boolean) {
  if (!cfi.startsWith("epubcfi(")) return;
  const manager = (rendition as unknown as { manager?: EpubManager }).manager;
  const flow = (rendition.settings as { flow?: string }).flow;
  if (!manager || flow !== "paginated" || manager.settings.direction === "rtl" || manager.settings.axis === "vertical") return;
  if (manager.layout.name === "pre-paginated") return;
  let spine: number;
  try {
    spine = new EpubCFI(cfi).spinePos;
  } catch {
    return;
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    const view = manager.views.all().find((v) => v.section?.index === spine);
    const contents = view?.contents;
    if (!view || !contents) return;
    await contents.document.fonts?.ready.catch(() => undefined);
    await frame();
    await frame();
    if (!stillWanted()) return;

    let range: Range | null = null;
    try {
      range = contents.range(cfi);
    } catch {
      return;
    }
    const target = range && firstVisibleCharacter(range);
    const rect = target?.getClientRects()[0] ?? target?.getBoundingClientRect();
    const delta = manager.layout.delta;
    const container = manager.container;
    if (!rect || !delta || !container) return;
    const x = view.element.offsetLeft + rect.left + Math.min(1, rect.width / 2);
    let left = Math.floor(x / delta) * delta;
    left = Math.max(0, Math.min(left, container.scrollWidth - delta));
    if (Math.abs(container.scrollLeft - left) < 2) return;
    manager.scrollTo(left, 0, true);
    await rendition.reportLocation();
  }
}
