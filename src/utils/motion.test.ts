import { expect, it } from "vitest";
import { cssMs } from "./motion";

it("reads CSS times in either unit, including the production build's short form", () => {
  expect(cssMs("180ms")).toBe(180);
  expect(cssMs(" .18s")).toBeCloseTo(180);
  expect(cssMs("0.01ms")).toBe(0.01);
  expect(cssMs("")).toBe(0);
});
