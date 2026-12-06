import { describe, expect, it } from "vitest";
import { createPdfRows, getFitScale, getPdfRowGeometry, getPdfRowSize, getPdfRowSizes } from "./spreadLayout";
import { anchorScroll } from "./zoomMath";

describe("PDF rows", () => {
  it.each([
    { spread: false, cover: true, rtl: true, expected: [[1], [2], [3], [4], [5], [6]] },
    { spread: true, cover: false, rtl: false, expected: [[1, 2], [3, 4], [5, 6]] },
    { spread: true, cover: true, rtl: false, expected: [[1], [2, 3], [4, 5], [6]] },
    { spread: true, cover: true, rtl: true, expected: [[1], [3, 2], [5, 4], [6]] },
    { spread: true, cover: false, rtl: true, expected: [[2, 1], [4, 3], [6, 5]] },
  ])("groups six pages with spread=$spread, cover=$cover and rtl=$rtl", ({ spread, cover, rtl, expected }) => {
    const rows = createPdfRows(6, spread, cover, rtl);
    expect(Array.from({ length: rows.count }, (_, row) => rows.pagesAt(row))).toEqual(expected);
    expected.forEach((pages, row) => pages.forEach((page) => expect(rows.rowOf(page)).toBe(row)));
  });

  it("handles empty and one-page PDFs and keeps an unpaired final page centered", () => {
    const empty = createPdfRows(0, true, true, true);
    expect(empty.count).toBe(0);
    expect(empty.pagesAt(0)).toEqual([]);
    expect(createPdfRows(1, true, true, true).pagesAt(0)).toEqual([1]);
    expect(createPdfRows(3, true, false, true).pagesAt(1)).toEqual([3]);
    expect(getPdfRowGeometry([3], () => ({ w: 400, h: 600 }), 0.5, 16, 375).pages[0].x).toBe(87.5);
  });
});

describe("PDF spread geometry", () => {
  const sizeOf = (page: number) => page === 1 ? { w: 600, h: 800 } : { w: 800, h: 600 };
  const pages = [2, 1];

  it("accounts for both singletons and spreads when measured rows differ from the default", () => {
    const known = new Map([
      [1, { w: 1600, h: 800 }],
      [2, { w: 200, h: 300 }],
      [8, { w: 300, h: 1000 }],
    ]);
    const rows = createPdfRows(8, true, true, false);
    const sizes = getPdfRowSizes(rows, known.keys(), (page) => known.get(page) ?? { w: 600, h: 800 });
    expect(sizes).toEqual(new Map([[1, { w: 1600, h: 1000 }], [2, { w: 1200, h: 800 }]]));
  });

  it("fits a mixed-size pair in a phone-width viewport with a fixed gutter", () => {
    const size = getPdfRowSize(pages, sizeOf);
    expect(size).toEqual({ w: 1400, h: 800 });
    const scale = getFitScale(size, pages.length, 375, 640, 24, 16, "fit-width");
    const row = getPdfRowGeometry(pages, sizeOf, scale, 16, 375);
    const [left, right] = row.pages;
    expect(left.page).toBe(2);
    expect(left.x).toBeCloseTo(24);
    expect(right.x - (left.x + left.w)).toBeCloseTo(16);
    expect(right.x + right.w).toBeCloseTo(351);
    expect(row.h).toBe(right.h);
  });

  it("uses the height limit when fitting a spread on a short screen", () => {
    const size = getPdfRowSize(pages, sizeOf);
    expect(getFitScale(size, pages.length, 1600, 448, 24, 16, "fit-page")).toBe(0.5);
  });

  it("subtracts the gutter even when a paired row is intrinsically narrower than the cover", () => {
    const cover = getFitScale({ w: 1210, h: 800 }, 1, 375, 640, 24, 16, "fit-width");
    const pair = getFitScale({ w: 1200, h: 800 }, 2, 375, 640, 24, 16, "fit-width");
    expect(pair).toBeLessThan(cover);
  });

  it.each([1, 2])("keeps the point under the cursor fixed across zoom on page %s", (page) => {
    const prevScale = 0.5;
    const nextScale = 2;
    const scrollLeft = 0;
    const scrollTop = 90;
    const initial = getPdfRowGeometry(pages, sizeOf, prevScale, 16, 900).pages.find((entry) => entry.page === page)!;
    const next = getPdfRowGeometry(pages, sizeOf, nextScale, 16, 2864).pages.find((entry) => entry.page === page)!;
    const contentOffset = { x: initial.x, y: 100 };
    const nextContentOffset = { x: next.x, y: 350 };
    const focal = { x: initial.x + initial.w * 0.7, y: 250 };
    const offset = anchorScroll({ focal, prevScale, nextScale, scrollLeft, scrollTop, contentOffset, nextContentOffset });
    expect((offset.scrollLeft + focal.x - next.x) / nextScale).toBeCloseTo((scrollLeft + focal.x - initial.x) / prevScale);
    expect((offset.scrollTop + focal.y - nextContentOffset.y) / nextScale).toBeCloseTo((scrollTop + focal.y - contentOffset.y) / prevScale);
  });
});
