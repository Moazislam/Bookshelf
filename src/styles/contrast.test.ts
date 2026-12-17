import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

function luminance(hex: string) {
  return hex.match(/../g)!.reduce((sum, pair, i) => {
    const c = parseInt(pair, 16) / 255;
    return sum + [0.2126, 0.7152, 0.0722][i] * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  }, 0);
}

it("keeps secondary text legible on all eight themes", () => {
  const themes = readFileSync("src/styles/globals.css", "utf8")
    .split("}")
    .filter((rule) => rule.includes("--fg-subtle:"));
  expect(themes).toHaveLength(8);
  for (const theme of themes) {
    const light = (name: string) => luminance(theme.split("--" + name + ": #")[1].slice(0, 6));
    for (const name of ["bg", "surface"]) {
      const a = light(name),
        b = light("fg-subtle");
      expect((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)).toBeGreaterThanOrEqual(4.5);
    }
  }
});
