import { expect, it, vi } from "vitest";
import { croppedOffset, fullPageX, sideMargin } from "./margins";

vi.mock("@/services/pdf", () => ({}));

it("round-trips a scroll offset on a trimmed page through full-page position", () => {
  // 10% trim on a 1000 px page leaves 800 px. Scrolled 100 px into the cropped page.
  const stored = fullPageX(100 / 800, 0.1);
  expect(stored).toBeCloseTo(0.2);
  expect(croppedOffset(stored, 0.1, 800)).toBeCloseTo(100);
  expect(croppedOffset(fullPageX(0, 0.1), 0.1, 800)).toBeCloseTo(0);
  expect(fullPageX(0.25, 0)).toBe(0.25);
});

it("detects a safe symmetric trim and leaves blank and edge-to-edge pages intact", () => {
  const data = new Uint8ClampedArray(400).fill(255);
  expect(sideMargin(data, 100, 1)).toBe(0);
  data[12 * 4] = data[85 * 4] = 0;
  expect(sideMargin(data, 100, 1)).toBe(10);
  data[0] = 0;
  expect(sideMargin(data, 100, 1)).toBe(0);
});

it("caps trim at 20%, rounds down, and protects the right edge too", () => {
  const data = new Uint8ClampedArray(400 * 4).fill(255);
  data[200 * 4] = 0;
  expect(sideMargin(data, 400, 1)).toBe(20);
  data[373 * 4] = 0;
  expect(sideMargin(data, 400, 1)).toBe(4);
  data[399 * 4] = 0;
  expect(sideMargin(data, 400, 1)).toBe(0);
});
