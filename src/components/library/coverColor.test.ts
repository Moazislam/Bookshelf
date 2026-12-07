import { describe, expect, it } from "vitest";
import { dominantCoverColor } from "./coverColor";

describe("dominantCoverColor", () => {
  it("averages nearby colours in the largest group", () => {
    const pixels = new Uint8ClampedArray([
      192, 64, 32, 255,
      196, 68, 36, 255,
      200, 72, 40, 255,
      32, 96, 192, 255,
      32, 96, 192, 255,
    ]);

    expect(dominantCoverColor(pixels)).toBe("#c44424");
  });

  it("weights the groups by opacity", () => {
    const pixels = new Uint8ClampedArray([
      88, 120, 156, 255,
      192, 64, 32, 100,
      196, 68, 36, 100,
      0, 0, 0, 0,
    ]);

    expect(dominantCoverColor(pixels)).toBe("#58789c");
  });

  it("returns no colour for an empty or transparent sample", () => {
    expect(dominantCoverColor(new Uint8ClampedArray())).toBeNull();
    expect(dominantCoverColor(new Uint8ClampedArray([255, 255, 255, 0]))).toBeNull();
  });
});
