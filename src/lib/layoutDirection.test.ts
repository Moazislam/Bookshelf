import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { normalizeLayoutDirection, resolveLayoutDirection } from "./layoutDirection";

const rtlLanguages = ["ar-EG", "he-IL", "fa-IR", "ur-PK", "ps-AF", "sd", "ckb-IQ", "ug-CN", "dv-MV", "yi", "iw", " KU_Arab_IQ "];
const ltrLanguages = ["en-US", "de-DE", "ku", "ku-Latn-TR", "art", "", undefined];

describe("Layout direction", () => {
  it.each(rtlLanguages)("uses RTL for %s in Auto", (language) => {
    expect(resolveLayoutDirection("auto", language)).toBe("rtl");
  });

  it.each(ltrLanguages)("uses LTR for %s in Auto", (language) => {
    expect(resolveLayoutDirection("auto", language)).toBe("ltr");
  });

  it("uses an explicit preference over the language", () => {
    expect(resolveLayoutDirection("ltr", "ar-EG")).toBe("ltr");
    expect(resolveLayoutDirection("rtl", "en-US")).toBe("rtl");
    expect(normalizeLayoutDirection("invalid")).toBe("ltr");
    expect(normalizeLayoutDirection(null)).toBe("ltr");
  });

  it("gives the pre-paint HTML the same direction without changing its language", () => {
    const html = readFileSync(new URL("../../index.html", import.meta.url), "utf8");
    const script = html.match(/<script id="layout-direction">([\s\S]*?)<\/script>/)![1];
    for (const language of [...rtlLanguages, ...ltrLanguages]) {
      for (const saved of ["auto", "ltr", "rtl", "invalid", null, undefined]) {
        const root = { lang: "en", dir: "" };
        runInNewContext(script, {
          document: { documentElement: root },
          localStorage: {
            getItem: () => {
              if (saved === undefined) throw new Error("Storage is unavailable");
              return saved;
            },
          },
          navigator: { languages: language === undefined ? [] : [language, "ar"] },
        });
        expect(root).toEqual({ lang: "en", dir: resolveLayoutDirection(normalizeLayoutDirection(saved), language) });
      }
    }
  });
});
