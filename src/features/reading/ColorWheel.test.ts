import { describe, expect, it } from "vitest";
import { hexToHsv, hsvToHex } from "./ColorWheel";
import { hlClass, hlVars, isCustomColor, swatchOf } from "./store";

describe("colour wheel conversions", () => {
  it("round-trips hex through HSV", () => {
    for (const hex of ["#ff0000", "#00ff00", "#0000ff", "#f28c28", "#808080", "#ffffff", "#5b9bd5"]) {
      expect(hsvToHex(hexToHsv(hex))).toBe(hex);
    }
  });

  it("maps the wheel's primaries", () => {
    expect(hsvToHex({ h: 0, s: 1, v: 1 })).toBe("#ff0000");
    expect(hsvToHex({ h: 120, s: 1, v: 1 })).toBe("#00ff00");
    expect(hsvToHex({ h: 240, s: 0, v: 1 })).toBe("#ffffff");
  });
});

describe("custom highlight colours", () => {
  it("styles named and custom colours", () => {
    expect(isCustomColor("#A1b2c3")).toBe(true);
    expect(isCustomColor("yellow")).toBe(false);
    expect(isCustomColor("#abc")).toBe(false);
    expect(hlClass("green")).toBe("hl-green");
    expect(hlClass("#a1b2c3")).toBe("hl-custom");
    expect(hlVars("#a1b2c3")).toEqual({ "--hl-custom": "#a1b2c3" });
    expect(hlVars("red")).toBeUndefined();
    expect(swatchOf("#a1b2c3")).toBe("#a1b2c3");
  });
});
