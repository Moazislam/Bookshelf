// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { charRect, foldCase, markFindMatches, pointFromOffset } from "./domText";

describe("markFindMatches", () => {
  it("marks the right words after a character whose lowercase form is longer", () => {
    const root = document.createElement("div");
    root.innerHTML = "<p>İstanbul is lovely. Ankara is lovely too.</p>";
    markFindMatches(root, "Lovely");
    const marks = [...root.querySelectorAll("mark.bs-search")].map((m) => m.textContent);
    expect(marks).toEqual(["lovely", "lovely"]);
  });

  it("keeps the length of the text when folding case", () => {
    const text = "İSTANBUL Straße ÀB";
    expect(foldCase(text)).toHaveLength(text.length);
    expect(foldCase("ABC")).toBe("abc");
  });
});

describe("pointFromOffset", () => {
  it("puts an offset at a text-node boundary at the start of the next node", () => {
    const root = document.createElement("div");
    root.innerHTML = "<p>ab</p><p>cd</p>";
    root.firstChild!.appendChild(document.createTextNode(""));
    const [ab, cd] = [...root.querySelectorAll("p")].map((p) => p.firstChild);
    const at = (offset: number) => {
      const point = pointFromOffset(root, offset);
      return point && [point.node, point.offset];
    };
    expect(at(0)).toEqual([ab, 0]);
    expect(at(1)).toEqual([ab, 1]);
    // Offset 2 is the "c" that starts the second paragraph, not the end of "ab".
    expect(at(2)?.[0]).toBe(cd);
    expect(at(2)?.[1]).toBe(0);
    // The very end of the text is still a point, past it is not.
    expect(at(4)?.[0]).toBe(cd);
    expect(at(4)?.[1]).toBe(2);
    expect(at(5)).toBeNull();
  });
});

describe("charRect", () => {
  it("measures the character at the offset and skips characters without a box", () => {
    const root = document.createElement("div");
    root.innerHTML = "<p>ab</p>\n<p>cd</p>";
    const measured: string[] = [];
    Range.prototype.getBoundingClientRect = function (this: Range) {
      measured.push(this.toString());
      return this.startContainer.parentNode === root ? new DOMRect() : new DOMRect(0, 10, 8, 16);
    };
    try {
      expect(charRect(root, 3)?.top).toBe(10);
      expect(charRect(root, 2)).toBeNull();
      expect(measured).toEqual(["c", "\n"]);
    } finally {
      delete (Range.prototype as Partial<Range>).getBoundingClientRect;
    }
  });
});
