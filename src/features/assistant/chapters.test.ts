import { describe, expect, it } from "vitest";
import type { TocItem } from "@/features/reading/store";
import { resolveCurrentChapter, resolveCurrentPageRange, resolveRecapRange } from "./chapters";

describe("chapter and range resolvers", () => {
  it("uses the live DOCX paragraph for all ranges while leaving the scroll fraction intact", () => {
    const doc = { format: "docx", pageCount: null } as const;
    const toc = [
      { label: "Introduction", locator: "p0@0", children: [] },
      { label: "Methods", locator: "p18@0", children: [] },
      { label: "Results", locator: "p32@0", children: [] },
    ];
    const location = { locator: "0.400000", paragraphLocator: "p25@0", progress: 0.4, label: "40%" };
    expect(resolveCurrentChapter(doc, toc, location)).toEqual({ title: "Methods", fromLocator: "p18@0", toLocator: "p32@0" });
    expect(resolveCurrentPageRange(doc, location)).toEqual({ title: null, fromLocator: "p25@0", toLocator: "p25@0" });
    expect(resolveRecapRange(doc, location)).toEqual({ title: "So far", fromLocator: null, toLocator: "p25@0" });
    expect(resolveCurrentChapter(doc, [], location)).toEqual({ title: null, fromLocator: "p25@0", toLocator: "p25@0" });
    expect(location.locator).toBe("0.400000");

    const split = { ...location, paragraphIndexMismatch: true };
    expect(resolveCurrentChapter(doc, toc, split).fromLocator).toBeNull();
    expect(resolveCurrentPageRange(doc, split).fromLocator).toBeNull();
    expect(resolveRecapRange(doc, split).toLocator).toBeNull();
  });

  it.each([
    ["docx", "0.400000"],
    ["docx", "p1corrupt"],
    ["txt", "0.400000"],
    ["md", "c32x"],
    ["pdf", "2.5"],
    ["pptx", "0"],
    ["cbz", "101"],
  ] as const)("rejects %s position %s before it can trigger a whole-book query", (format, locator) => {
    const doc = { format, pageCount: 100 };
    const location = { locator, progress: 0.4, label: "40%" };
    const unavailable = { title: null, fromLocator: null, toLocator: null };
    expect(resolveCurrentChapter(doc, [], location)).toEqual(unavailable);
    expect(resolveCurrentPageRange(doc, location)).toEqual(unavailable);
    expect(resolveRecapRange(doc, location)).toEqual(unavailable);
  });

  it("prefers an EPUB section href over CFI and repeated labels, keeping CFI as a fallback", () => {
    const doc = { format: "epub", pageCount: null } as const;
    const toc = [
      { label: "Start", locator: "ch1.xhtml", children: [] },
      { label: "Start", locator: "ch2.xhtml#start", children: [] },
      { label: "Middle", locator: "ch2.xhtml#middle", children: [] },
      { label: "Conclusion", locator: "ch3.xhtml", children: [] },
    ];
    const saved = { locator: "epubcfi(/6/4!/4/2)", progress: 0.4, label: "Start" };
    const live = { ...saved, sectionHref: "ch2.xhtml" };
    expect(resolveCurrentChapter(doc, toc, live)).toEqual({ title: "Start", fromLocator: "ch2.xhtml#start", toLocator: "ch3.xhtml" });
    expect(resolveCurrentPageRange(doc, live)).toEqual({ title: "Start", fromLocator: "ch2.xhtml", toLocator: "ch2.xhtml" });
    expect(resolveRecapRange(doc, live).toLocator).toBe("ch2.xhtml");
    expect(resolveRecapRange(doc, saved).toLocator).toBe(saved.locator);
  });

  it("uses the Markdown heading before the visible character, regardless of screen number", () => {
    const doc = { format: "md", pageCount: null } as const;
    const toc = [
      { label: "Methods", locator: "c180", children: [] },
      { label: "Results", locator: "c450", children: [] },
    ];
    const location = { locator: "c320", page: 2, total: 5, label: "40%", progress: 0.4 };
    expect(resolveCurrentChapter(doc, toc, location)).toEqual({ title: "Methods", fromLocator: "c180", toLocator: "c450" });
    expect(resolveCurrentChapter(doc, toc, { ...location, locator: "c450" })).toEqual({
      title: "Results",
      fromLocator: "c450",
      toLocator: null,
    });
    expect(resolveCurrentChapter(doc, toc, { ...location, locator: "c20" })).toEqual({ title: null, fromLocator: "c20", toLocator: "c20" });
  });

  it("accepts a persisted PDF page fraction only within known bounds", () => {
    const location = { locator: "14@0.500", progress: 0.4, label: "Page 14" };
    expect(resolveRecapRange({ format: "pdf" }, location).toLocator).toBe("14");
    expect(resolveRecapRange({ format: "pdf" }, { ...location, total: 10 }).toLocator).toBeNull();
  });

  it("resolves PDF chapter ranges from TOC and falls back to a 5-page window", () => {
    const toc: TocItem[] = [
      { label: "Introduction", locator: "1", children: [] },
      { label: "Chapter 1", locator: "9", children: [] },
      { label: "Chapter 2", locator: "24", children: [] },
    ];
    expect(
      resolveCurrentChapter({ format: "pdf", pageCount: 100 }, toc, {
        locator: "14",
        progress: 0.14,
        label: "Page 14 of 100",
        page: 14,
        total: 100,
      }),
    ).toEqual({ title: "Chapter 1", fromLocator: "9", toLocator: "24" });

    expect(
      resolveCurrentChapter({ format: "pdf", pageCount: 20 }, [], {
        locator: "18",
        progress: 0.9,
        label: "Page 18 of 20",
        page: 18,
        total: 20,
      }),
    ).toEqual({ title: "Pages 18–20", fromLocator: "18", toLocator: "21" });
  });

  it("resolves EPUB, DOCX, and Markdown heading ranges and spoiler-free recap", () => {
    const epubToc: TocItem[] = [
      { label: "Part I", locator: "ch1.xhtml#s1", children: [] },
      { label: "Part II", locator: "ch2.xhtml", children: [] },
    ];
    expect(
      resolveCurrentChapter({ format: "epub", pageCount: 2 }, epubToc, {
        locator: "epubcfi(/6/2!/4/2)",
        progress: 0.2,
        label: "Part I",
      }),
    ).toEqual({ title: "Part I", fromLocator: "ch1.xhtml#s1", toLocator: "ch2.xhtml" });

    const docxToc: TocItem[] = [
      { label: "Overview", locator: "p0@0", children: [] },
      { label: "Methods", locator: "p18@0", children: [] },
    ];
    expect(
      resolveCurrentChapter({ format: "docx", pageCount: 4 }, docxToc, {
        locator: "p10@0",
        progress: 0.3,
        label: "Overview",
      }),
    ).toEqual({ title: "Overview", fromLocator: "p0@0", toLocator: "p18@0" });

    expect(resolveRecapRange({ format: "pdf" }, { locator: "15", progress: 0.15, label: "Page 15", page: 15, total: 100 })).toEqual({
      title: "Pages 1–15",
      fromLocator: null,
      toLocator: "15",
    });

    expect(resolveCurrentPageRange({ format: "pdf" }, { locator: "15", progress: 0.15, label: "Page 15", page: 15, total: 100 })).toEqual({
      title: "Page 15",
      fromLocator: "15",
      toLocator: "15",
    });
  });
});
