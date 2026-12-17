import type { Document, Highlight, Anchor } from "@/types";
import { api, errorMessage } from "@/services/api";

type PdfRect = Extract<Anchor, { kind: "pdf" }>["rects"][number] & { p?: number };

function validAnchor(a: Anchor, text: string) {
  if (typeof a?.quote?.exact !== "string" || typeof a.quote.prefix !== "string" || typeof a.quote.suffix !== "string") return false;
  switch (a.kind) {
    case "text":
      return (
        a.quote.exact.trim() === text.trim() &&
        Number.isSafeInteger(a.start) &&
        a.start >= 0 &&
        Number.isSafeInteger(a.end) &&
        a.end > a.start
      );
    case "epub":
      return a.quote.exact === text && typeof a.cfi === "string" && a.cfi.length > 0;
    case "pdf": {
      if (
        !Number.isSafeInteger(a.page) ||
        a.page <= 0 ||
        !Array.isArray(a.rects) ||
        !a.rects.length ||
        !a.rects.every(
          (r: PdfRect) =>
            r &&
            (r.p == null || (Number.isSafeInteger(r.p) && r.p >= a.page)) &&
            [r.x, r.y, r.w, r.h].every((n) => Number.isFinite(n) && n >= 0 && n <= 1),
        )
      )
        return false;

      // Browser selection may add line breaks. The saved quote only covers the first page.
      const quote = a.quote.exact.replace(/\s/g, "");
      const selected = text.replace(/\s/g, "");
      return (
        quote === selected || (quote.length > 0 && selected.startsWith(quote) && a.rects.some((r: PdfRect) => (r.p ?? a.page) > a.page))
      );
    }
    default:
      return false;
  }
}

function key(id: string, h: Highlight) {
  const a = h.anchor;
  let position: unknown = h.locator;
  if (a?.kind === "text") position = [a.start, a.end];
  if (a?.kind === "epub") position = a.cfi;
  if (a?.kind === "pdf" && Array.isArray(a.rects)) {
    position = [a.page, a.rects.map((r: PdfRect) => [r?.p ?? a.page, r?.x, r?.y, r?.w, r?.h])];
  }
  const comment = typeof h.comment === "string" && h.comment.trim() ? h.comment : null;
  return JSON.stringify([id, a?.kind, position, h.text, comment]);
}

export async function importHighlights(raw: string, books: Document[]) {
  const rows = JSON.parse(raw);
  if (!Array.isArray(rows)) throw new Error("Choose a BookShelf highlights JSON export.");
  const hashes = new Map(books.map((b) => [b.contentHash, b]));
  const ids = new Map(books.map((b) => [b.id, b]));
  const seen = new Set((await api.listHighlights()).map((h) => key(h.documentId, h)));
  let merged = 0,
    duplicates = 0;
  const skipped: string[] = [];
  for (const h of rows) {
    const title = String(h?.documentTitle ?? "Unknown book");
    const book = h?.contentHash ? hashes.get(h.contentHash) : ids.get(h?.documentId);
    if (!book) {
      skipped.push(title + " — no matching book");
      continue;
    }
    if (
      typeof h.text !== "string" ||
      !h.text.trim() ||
      typeof h.locator !== "string" ||
      !Number.isFinite(h.sortKey) ||
      !validAnchor(h.anchor, h.text) ||
      h.anchor.kind !== (book.format === "pdf" || book.format === "epub" ? book.format : "text")
    ) {
      skipped.push(title + " — invalid location");
      continue;
    }
    const identity = key(book.id, h);
    if (seen.has(identity)) {
      duplicates++;
      continue;
    }
    try {
      await api.createHighlight({
        documentId: book.id,
        locator: h.locator,
        anchor: h.anchor,
        text: h.text,
        label: h.label ?? null,
        color: h.color,
        comment: h.comment,
        sortKey: h.sortKey,
      });
      seen.add(identity);
      merged++;
    } catch (error) {
      skipped.push(title + " — " + errorMessage(error));
    }
  }
  return { merged, duplicates, skipped };
}
