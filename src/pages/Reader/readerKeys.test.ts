// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import { useSettings } from "@/stores/settings";
import { arrowTurn, isRtlReading, readingRtlNow } from "./readerKeys";

const pdf = { format: "pdf", pdfRtl: true, pdfSpread: true, pdfLayout: "paged" } as const;

describe("reader arrow keys follow the reading direction", () => {
  it("keeps ArrowRight as next and ArrowLeft as previous in left-to-right books", () => {
    expect(arrowTurn("ArrowRight", false)).toBe("next");
    expect(arrowTurn("ArrowLeft", false)).toBe("prev");
  });

  it("swaps the arrows in right-to-left books", () => {
    expect(arrowTurn("ArrowLeft", true)).toBe("next");
    expect(arrowTurn("ArrowRight", true)).toBe("prev");
  });

  it("ignores keys that are not left or right arrows", () => {
    for (const key of ["ArrowUp", "ArrowDown", "PageUp", "PageDown", " "]) expect(arrowTurn(key, true)).toBeUndefined();
  });

  it("reads EPUB direction from the book's container", () => {
    expect(isRtlReading({ format: "epub", epubDir: "rtl" })).toBe(true);
    expect(isRtlReading({ format: "epub", epubDir: "ltr" })).toBe(false);
    expect(isRtlReading({ format: "epub" })).toBe(false);
  });

  it("mirrors PDF only for paged right-to-left spreads outside presentation", () => {
    expect(isRtlReading(pdf)).toBe(true);
    expect(isRtlReading({ ...pdf, pdfSpread: false })).toBe(false);
    expect(isRtlReading({ ...pdf, pdfRtl: false })).toBe(false);
    expect(isRtlReading({ ...pdf, presenting: true })).toBe(false);
  });

  it("leaves other formats left to right", () => {
    expect(isRtlReading({ format: "cbz", pdfRtl: true, pdfSpread: true, epubDir: "rtl" })).toBe(false);
  });
});

describe("readingRtlNow", () => {
  it("reads the PDF settings and the EPUB container at call time", () => {
    const values = useSettings.getState().values;
    useSettings.setState({
      values: { ...values, "reading.pdfRightToLeft": true, "reading.pdfSpread": true, "reading.pdfLayout": "single" },
    });
    expect(readingRtlNow("pdf", null, false)).toBe(true);
    expect(readingRtlNow("pdf", null, true)).toBe(false);
    useSettings.setState({ values: { ...values, "reading.pdfRightToLeft": true, "reading.pdfSpread": false } });
    expect(readingRtlNow("pdf", null, false)).toBe(false);
    useSettings.setState({ values });
    const surface = document.createElement("div");
    surface.innerHTML = '<div class="epub-container" dir="rtl"></div>';
    expect(readingRtlNow("epub", surface, false)).toBe(true);
  });
});
