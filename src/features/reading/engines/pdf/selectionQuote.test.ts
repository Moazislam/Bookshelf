// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { quoteFrom } from "../../store";
import { pdfSelectionOffsets } from "./selectionQuote";

describe("pdfSelectionOffsets", () => {
  it("uses the OCR text layer's raw newline and whitespace characters", () => {
    const layer = document.createElement("div");
    layer.innerHTML = "<span>first line  </span><br>\n<span>second line</span>";
    const range = document.createRange();
    range.setStart(layer.children[0].firstChild!, 6);
    range.setEnd(layer.children[2].firstChild!, 6);

    const { pageText, start, end } = pdfSelectionOffsets(range, layer);
    expect(start).toBe(6);
    expect(quoteFrom(pageText, start, end)).toEqual({ exact: "line  \nsecond", prefix: "first ", suffix: " line" });
  });

  it("uses no character for a native line break without a newline node", () => {
    const layer = document.createElement("div");
    layer.innerHTML = "<span>first line</span><br><span>second line</span>";
    const range = document.createRange();
    range.setStart(layer.children[0].firstChild!, 6);
    range.setEnd(layer.children[2].firstChild!, 6);

    const { pageText, start, end } = pdfSelectionOffsets(range, layer);
    expect(quoteFrom(pageText, start, end)).toEqual({ exact: "linesecond", prefix: "first ", suffix: " line" });
  });

  it("includes leading whitespace selected by the range", () => {
    const layer = document.createElement("div");
    layer.textContent = "before  selected after";
    const range = document.createRange();
    range.setStart(layer.firstChild!, 6);
    range.setEnd(layer.firstChild!, 16);

    expect(pdfSelectionOffsets(range, layer)).toEqual({ pageText: "before  selected after", start: 6, end: 16 });
  });

  it("stops a selection that spans pages at the end of the first text layer", () => {
    const pages = document.createElement("div");
    pages.innerHTML = "<div><span>first page</span></div><div><span>second page</span></div>";
    const [firstLayer, secondLayer] = Array.from(pages.children);
    const range = document.createRange();
    range.setStart(firstLayer.querySelector("span")!.firstChild!, 6);
    range.setEnd(secondLayer.querySelector("span")!.firstChild!, 6);

    const { pageText, start, end } = pdfSelectionOffsets(range, firstLayer);
    expect(start).toBe(6);
    expect(end).toBe(10);
    expect(quoteFrom(pageText, start, end)).toEqual({ exact: "page", prefix: "first ", suffix: "" });
    expect(range.toString()).toBe("pagesecond");
  });

  it("clamps a start outside the text layer to its first character", () => {
    const page = document.createElement("div");
    page.innerHTML = "<span>outside</span><div class='textLayer'><span>page text</span></div>";
    const layer = page.querySelector(".textLayer")!;
    const range = document.createRange();
    range.setStart(page.firstElementChild!.firstChild!, 4);
    range.setEnd(layer.firstElementChild!.firstChild!, 4);

    expect(pdfSelectionOffsets(range, layer)).toEqual({ pageText: "page text", start: 0, end: 4 });
  });
});
