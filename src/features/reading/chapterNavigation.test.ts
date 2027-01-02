import { describe, expect, it } from "vitest";
import { flattenChapters, headingIndexAt, sectionLocator } from "./chapterNavigation";

describe("reader chapter navigation", () => {
  it.each([
    {
      format: "docx",
      position: { locator: "0.400000", paragraphLocator: "p25@0" },
      headings: ["p0@0", "p18@0", "p32@0"],
    },
    {
      format: "md",
      position: { locator: "c320", page: 2, total: 5 },
      headings: ["c0", "c180", "c450"],
    },
  ] as const)("finds both adjacent headings mid-chapter in $format", ({ format, position, headings }) => {
    const chapters = flattenChapters(format, [
      { label: "First", locator: headings[0], children: [{ label: "Second", locator: headings[1], children: [] }] },
      { label: "Third", locator: headings[2], children: [] },
    ]);
    const location = { ...position, progress: 0.4, label: "40%" };
    const active = headingIndexAt(format, chapters, sectionLocator(format, location));
    expect(chapters[active - 1].locator).toBe(headings[0]);
    expect(chapters[active]).toMatchObject({ locator: headings[1], depth: 1 });
    expect(chapters[active + 1].locator).toBe(headings[2]);
    expect(headingIndexAt(format, chapters, headings[0])).toBe(0);
    expect(headingIndexAt(format, chapters, headings[2])).toBe(2);
  });

  it("does not turn a DOCX percentage into a chapter index", () => {
    const chapters = flattenChapters("docx", [{ label: "First", locator: "p0@0", children: [] }]);
    const locator = sectionLocator("docx", { locator: "0.400000", label: "40%", progress: 0.4 });
    expect(headingIndexAt("docx", chapters, locator)).toBe(-1);
  });
});
