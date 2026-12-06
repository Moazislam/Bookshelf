import { describe, expect, it } from "vitest";
import { normalizePdfRotation, rotatePdfPoint, rotatePdfRect } from "./rotation";

describe("PDF rotation", () => {
  it("wraps clockwise and counterclockwise turns", () => {
    expect(normalizePdfRotation(-90)).toBe(270);
    expect(normalizePdfRotation(450)).toBe(90);
  });

  it("maps points clockwise from the top left", () => {
    const corner = { x: 0, y: 0 };
    expect(rotatePdfPoint(corner, 90)).toEqual({ x: 1, y: 0 });
    expect(rotatePdfPoint(corner, 180)).toEqual({ x: 1, y: 1 });
    expect(rotatePdfPoint(corner, 270)).toEqual({ x: 0, y: 1 });
  });

  it("swaps rectangle dimensions while preserving the page", () => {
    const rect = { x: 0.125, y: 0.25, w: 0.5, h: 0.125, p: 7 };
    expect(rotatePdfRect(rect, 90)).toEqual({ x: 0.625, y: 0.125, w: 0.125, h: 0.5, p: 7 });
  });

  it.each([0, 90, 180, 270])("restores a saved anchor after undoing %d degrees", (degrees) => {
    const rect = { x: 0.25, y: 0.125, w: 0.5, h: 0.25, p: 7 };
    expect(rotatePdfRect(rotatePdfRect(rect, degrees), -degrees)).toEqual(rect);
  });
});
