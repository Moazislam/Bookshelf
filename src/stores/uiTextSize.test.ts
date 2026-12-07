import { describe, expect, it } from "vitest";
import { normalizeUiTextSize, UI_TEXT_SIZE_SCALE } from "./uiTextSize";

describe("UI text size", () => {
  it.each([
    ["small", 0.9],
    ["default", 1],
    ["large", 1.125],
    ["larger", 1.25],
  ])("scales %s to %s times the default size", (size, scale) => {
    expect(normalizeUiTextSize(size)).toBe(size);
    expect(UI_TEXT_SIZE_SCALE[normalizeUiTextSize(size)]).toBe(scale);
  });

  it.each([undefined, null, 125, "unknown", "constructor"])("defaults for an unsupported stored value (%s)", (value) => {
    expect(normalizeUiTextSize(value)).toBe("default");
  });
});
