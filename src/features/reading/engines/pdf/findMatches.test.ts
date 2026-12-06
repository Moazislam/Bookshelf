import { describe, expect, it } from "vitest";
import type { OcrLine } from "@/types";
import { createOcrPageFindText, createPageFindText, findMatchesInPageOrder, findPageMatches, prepareFindQuery } from "./findMatches";

const item = (str: string, hasEOL = false) => ({ str, hasEOL });
const search = (source: ReturnType<typeof createPageFindText>, query: string, matchCase = false, wholeWord = false) =>
  findPageMatches(source, 4, prepareFindQuery(query, { matchCase, wholeWord }));

const line = (text: string, x: number, y: number): OcrLine => ({ text, x, y, w: 0.25, h: 0.04, conf: 1 });

describe("PDF find ranges", () => {
  it("matches case and diacritics independently and keeps source character offsets", () => {
    const page = createPageFindText([item("CAFÉ café cafe\u0301")]);
    const matches = search(page, "cafe");
    expect(matches.map(({ start, end }) => [start.offset, end.offset])).toEqual([[0, 4], [5, 9], [10, 15]]);
    expect(search(page, "café", true)).toEqual(matches.slice(1));
    expect(search(page, "CAFE", true)).toEqual(matches.slice(0, 1));
  });

  it("maps a phrase split across PDF text items and line breaks", () => {
    const page = createPageFindText([item("prefix fi"), item("rst", true), { type: "beginMarkedContent" }, item(""), item("  second suffix")]);
    expect(search(page, "first second")).toEqual([
      { page: 4, start: { item: 0, offset: 7 }, end: { item: 3, offset: 8 } },
    ]);
  });

  it("uses Unicode word boundaries and ignores punctuation between words", () => {
    const page = createPageFindText([item("café décafé caféine café-café café_1 𐐀café")]);
    const matches = search(page, "cafe", false, true);
    expect(matches.map(({ start }) => start.offset)).toEqual([0, 20, 25]);
    expect(search(page, "cafe")).toHaveLength(7);
  });

  it("maps an expanded ligature back to one printed glyph", () => {
    const page = createPageFindText([item("aﬀ b")]);
    expect(search(page, "f")).toEqual([{ page: 4, start: { item: 0, offset: 1 }, end: { item: 0, offset: 2 } }]);
    expect(search(page, "ff b")).toEqual([{ page: 4, start: { item: 0, offset: 1 }, end: { item: 0, offset: 4 } }]);
  });

  it("handles empty pages and whitespace-only queries", () => {
    expect(search(createPageFindText([item("", true)]), "a")).toEqual([]);
    expect(search(createPageFindText([item("a b")]), "\t ")).toEqual([]);
  });
});

describe("OCR PDF find ranges", () => {
  it("maps a phrase across OCR fragments and rows in render order", () => {
    const page = createOcrPageFindText([
      line("third suffix", 0.1, 0.3),
      line("second", 0.6, 0.1),
      line("prefix first", 0.1, 0.105),
    ]);

    expect(search(page, "first second third")).toEqual([
      { page: 4, start: { item: 0, offset: 7 }, end: { item: 2, offset: 5 } },
    ]);
  });

  it("keeps span indexes across empty lines and maps back to the original characters", () => {
    const page = createOcrPageFindText([
      line("a", 0.1, 0.1),
      line("", 0.1, 0.2),
      line(" cafe\u0301", 0.1, 0.3),
    ]);

    expect(search(page, "cafe")).toEqual([
      { page: 4, start: { item: 2, offset: 1 }, end: { item: 2, offset: 6 } },
    ]);
    expect(search(createOcrPageFindText([]), "cafe")).toEqual([]);
  });

  it("maps RTL fragments in the order they render", () => {
    const page = createOcrPageFindText([
      line("عليكم", 0.1, 0.1),
      line("السلام", 0.6, 0.105),
    ]);

    expect(search(page, "السلام عليكم")).toEqual([
      { page: 4, start: { item: 0, offset: 0 }, end: { item: 1, offset: 5 } },
    ]);
  });

  it("counts native and OCR matches in document order when scanning wraps", () => {
    const query = prepareFindQuery("match", { matchCase: false, wholeWord: true });
    const pages = new Map([
      [2, findPageMatches(createOcrPageFindText([line("match match", 0.1, 0.1)]), 2, query)],
      [3, findPageMatches(createPageFindText([item("no text here")]), 3, query)],
      [1, findPageMatches(createPageFindText([item("match")]), 1, query)],
    ]);

    expect(findMatchesInPageOrder(pages).map(({ page, start }) => [page, start.offset])).toEqual([
      [1, 0], [2, 0], [2, 6],
    ]);
  });
});
