import { expect, it } from "vitest";
import { contrastRatio, leanAngle, packShelves, shelfOf, spineColors, spineHeight, spineWidth, verticalNeighbour } from "./shelfLayout";

it("makes thicker books wider, within limits", () => {
  expect(spineWidth(10, false)).toBe(34);
  expect(spineWidth(10, true)).toBe(44);
  expect(spineWidth(600, false)).toBeGreaterThan(spineWidth(300, false));
  expect(spineWidth(9000, false)).toBe(64);
  expect(spineWidth(null, false)).toBe(spineWidth(300, false));
  expect(spineWidth(0, false)).toBe(spineWidth(300, false));
  for (const id of ["a", "b", "42", "كتاب"]) {
    expect(spineHeight(id)).toBeGreaterThanOrEqual(0.82);
    expect(spineHeight(id)).toBeLessThanOrEqual(1);
  }
});

it("leans a last book only where there is room and support", () => {
  const ids = Array.from({ length: 60 }, (_, i) => "book" + i);
  const angles = ids.map((id) => leanAngle(id, 190, 220, 60));
  expect(angles.some((angle) => angle > 0)).toBe(true);
  expect(angles.some((angle) => angle === 0)).toBe(true);
  expect(ids.every((id) => leanAngle(id, 190, 220, 10) === 0)).toBe(true);
  expect(ids.every((id) => leanAngle(id, 220, 180, 60) === 0)).toBe(true);
});

it("fills shelves in order without overflowing", () => {
  const widths = Array.from({ length: 200 }, (_, i) => 34 + ((i * 7) % 31));
  const starts = packShelves(widths, 358, 3);
  expect(starts[0]).toBe(0);
  starts.forEach((start, row) => {
    const shelf = widths.slice(start, starts[row + 1]);
    expect(shelf.reduce((sum, width) => sum + width, (shelf.length - 1) * 3)).toBeLessThanOrEqual(358);
    for (let i = start; i < start + shelf.length; i++) expect(shelfOf(starts, i)).toBe(row);
  });
  expect(packShelves([], 358, 3)).toEqual([]);
  // A book wider than the shelf still gets one.
  expect(packShelves([50, 50], 20, 3)).toEqual([0, 1]);
});

it("moves up and down to the nearest book", () => {
  const widths = [40, 40, 40, 60, 60, 40];
  const starts = packShelves(widths, 126, 3);
  expect(starts).toEqual([0, 3, 5]);
  expect(verticalNeighbour(widths, starts, 3, 0, 1)).toBe(3);
  expect(verticalNeighbour(widths, starts, 3, 2, 1)).toBe(4);
  expect(verticalNeighbour(widths, starts, 3, 4, 1)).toBe(5);
  expect(verticalNeighbour(widths, starts, 3, 5, -1)).toBe(3);
  expect(verticalNeighbour(widths, starts, 3, 0, -1)).toBeUndefined();
  expect(verticalNeighbour(widths, starts, 3, 5, 1)).toBeUndefined();
});

it("keeps every spine's title readable", () => {
  for (let i = 0; i < 4096; i += 5) {
    const color = "#" + [i >> 8, (i >> 4) & 15, i & 15].map((c) => c.toString(16).repeat(2)).join("");
    expect(contrastRatio(...spineColors("Any", color))).toBeGreaterThanOrEqual(4.5);
  }
  for (let i = 0; i < 40; i++) expect(contrastRatio(...spineColors("Book " + i, null))).toBeGreaterThanOrEqual(4.5);
});
