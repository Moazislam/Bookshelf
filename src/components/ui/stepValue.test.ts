import { expect, it } from "vitest";
import { stepValue } from "./stepValue";

const spacing = { min: 1.2, max: 2.4, step: 0.05 };

it("steps without floating-point dust and stops at both ends", () => {
  expect(stepValue(1.65, 1, spacing)).toBe(1.7);
  expect(stepValue(1.65, -1, spacing)).toBe(1.6);
  expect(stepValue(2.4, 1, spacing)).toBe(2.4);
  expect(stepValue(1.2, -1, spacing)).toBe(1.2);
  expect(stepValue(100, 1, { min: 70, max: 200, step: 5 })).toBe(105);
});
