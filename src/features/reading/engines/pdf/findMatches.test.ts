import { describe, expect, it } from "vitest";
import { createPageFindText, findPageMatches, prepareFindQuery } from "./findMatches";

const item = (str: string, hasEOL = false) => ({ str, hasEOL });
const search = (source: ReturnType<typeof createPageFindText>, query: string, matchCase = false, wholeWord = false) =>
  findPageMatches(source, 4, prepareFindQuery(query, { matchCase, wholeWord }));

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
