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

const contrast = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

it("keeps the focus colour and off switches visible on every palette and accent", () => {
  const css = readFileSync("src/styles/globals.css", "utf8");
  // The focus colour is the solid accent, so the accent is what gets measured.
  const rings = css.match(/--ring:[^;]+;/g)!;
  expect(rings.filter((ring) => ring !== "--ring: var(--accent);")).toEqual([]);

  const block = (selector: string) => css.split("\n" + selector + " {")[1].split("}")[0];
  const hex = (rule: string, name: string) => rule.split("--" + name + ": #")[1].slice(0, 6);
  const palettes = [
    { dark: false, names: ["snow", "sepia", "sage"], base: ":root" },
    { dark: true, names: ["midnight", "oled", "mocha"], base: ".dark" },
  ].flatMap(({ dark, names, base }) =>
    [base, ...names.map((name) => `:root[data-palette="${name}"]`)].map((selector) => ({ dark, base, selector })),
  );
  expect(palettes).toHaveLength(8);

  const weak: string[] = [];
  const check = (label: string, a: string, b: string) => {
    const ratio = contrast(luminance(a), luminance(b));
    if (ratio < 3) weak.push(`${label} ${ratio.toFixed(2)}`);
  };
  for (const { dark, base, selector } of palettes) {
    const rule = block(selector);
    check(`${selector} switch-off/white`, hex(rule, "switch-off"), "ffffff");
    check(`${selector} switch-off/surface`, hex(rule, "switch-off"), hex(rule, "surface"));
    for (const accent of ["", "ink", "moss", "plum", "slate"]) {
      const color = hex(accent ? block(`${dark ? ".dark" : ":root"}[data-accent="${accent}"]`) : block(base), "accent");
      for (const name of ["bg", "surface", "sidebar"]) {
        check(`${selector} ${accent || "default"}/${name}`, color, hex(rule, name));
      }
    }
  }
  expect(weak).toEqual([]);
});
