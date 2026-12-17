import { describe, expect, it } from "vitest";
import { mergeTypography, migrateReadingWidth, parseTypographyOverrides, READING_LINE_LENGTHS, type ReadingTypography } from "./typography";

const defaults: ReadingTypography = { font: "literata", fontSize: 100, lineHeight: 1.65, align: "left", width: "medium", theme: "auto" };

describe("mergeTypography", () => {
  it("uses book overrides for edited fields and keeps following the other defaults", () => {
    const overrides = { fontSize: 125, theme: "true-black" } as const;
    expect(mergeTypography(defaults, overrides)).toEqual({ ...defaults, ...overrides });
    const changed = { ...defaults, fontSize: 90, width: "wide" } as const;
    expect(mergeTypography(changed, overrides)).toEqual({ ...changed, ...overrides });
  });

  it("uses all defaults after reset", () => {
    expect(mergeTypography(defaults, {})).toEqual(defaults);
  });
});

describe("reading width", () => {
  it("maps the presets to their maximum line lengths in ch", () => {
    expect(READING_LINE_LENGTHS).toEqual({ narrow: 55, medium: 68, wide: 80 });
  });

  it.each([
    [0, "wide"],
    [1, "wide"],
    [2, "medium"],
    [3, "narrow"],
    [4, "narrow"],
  ])("migrates old margins %s to %s", (margins, expected) => {
    expect(migrateReadingWidth(undefined, margins)).toBe(expected);
  });

  it("keeps a saved width and ignores invalid legacy values", () => {
    expect(migrateReadingWidth("wide", 4)).toBe("wide");
    expect(migrateReadingWidth("toString", 2)).toBe("medium");
    expect(migrateReadingWidth(undefined, 5)).toBeUndefined();
    expect(migrateReadingWidth(undefined, "2")).toBeUndefined();
  });
});

describe("parseTypographyOverrides", () => {
  it("maps old per-book margins and keeps saved Dark themes", () => {
    expect(parseTypographyOverrides('{"margins":4,"theme":"dark"}')).toEqual({ width: "narrow", theme: "dark" });
  });

  it("uses new per-book width in preference to old margins", () => {
    expect(parseTypographyOverrides('{"width":"wide","margins":4}')).toEqual({ width: "wide" });
  });

  it("ignores invalid fields and stale settings", () => {
    expect(parseTypographyOverrides('{"lineHeight":null,"fontSize":"120","font":"sans","theme":"night","custom":true}')).toEqual({
      font: "sans",
    });
    expect(parseTypographyOverrides("broken JSON")).toEqual({});
    expect(parseTypographyOverrides(null)).toEqual({});
  });
});
