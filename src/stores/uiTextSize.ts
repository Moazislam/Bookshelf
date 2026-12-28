export const UI_TEXT_SIZE_SCALE = {
  small: 0.9,
  default: 1,
  large: 1.125,
  larger: 1.25,
} as const;

export type UiTextSize = keyof typeof UI_TEXT_SIZE_SCALE;

export function normalizeUiTextSize(value: unknown): UiTextSize {
  return typeof value === "string" && Object.hasOwn(UI_TEXT_SIZE_SCALE, value) ? (value as UiTextSize) : "default";
}
