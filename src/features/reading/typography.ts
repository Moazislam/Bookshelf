import type { Settings } from "@/stores/settings";

export const READING_LINE_LENGTHS = { narrow: 55, medium: 68, wide: 80 } as const;
export type ReadingWidth = keyof typeof READING_LINE_LENGTHS;

export const READING_WIDTH_OPTIONS = [
  { value: "narrow", label: "Narrow" },
  { value: "medium", label: "Medium" },
  { value: "wide", label: "Wide" },
] satisfies { value: ReadingWidth; label: string }[];

export const READING_THEME_OPTIONS = [
  { value: "auto", label: "Auto" },
  { value: "light", label: "Light" },
  { value: "sepia", label: "Sepia" },
  { value: "dark", label: "Dark" },
  { value: "true-black", label: "True black" },
] satisfies { value: Settings["reading.theme"]; label: string }[];

type TypographyField = "font" | "fontSize" | "lineHeight" | "align" | "width" | "theme";
export type TypographyValue<K extends TypographyField> = Settings[`reading.${K}`];
export type ReadingTypography = { [K in TypographyField]: TypographyValue<K> };
export type TypographyOverrides = Partial<ReadingTypography>;

export function typographyFromSettings(settings: Settings): ReadingTypography {
  return {
    font: settings["reading.font"],
    fontSize: settings["reading.fontSize"],
    lineHeight: settings["reading.lineHeight"],
    align: settings["reading.align"],
    width: settings["reading.width"],
    theme: settings["reading.theme"],
  };
}

export function mergeTypography(defaults: ReadingTypography, overrides: TypographyOverrides): ReadingTypography {
  return {
    font: overrides.font ?? defaults.font,
    fontSize: overrides.fontSize ?? defaults.fontSize,
    lineHeight: overrides.lineHeight ?? defaults.lineHeight,
    align: overrides.align ?? defaults.align,
    width: overrides.width ?? defaults.width,
    theme: overrides.theme ?? defaults.theme,
  };
}

export function isReadingWidth(value: unknown): value is ReadingWidth {
  return typeof value === "string" && Object.hasOwn(READING_LINE_LENGTHS, value);
}

export function migrateReadingWidth(width: unknown, margins: unknown): ReadingWidth | undefined {
  if (isReadingWidth(width)) return width;
  // The old scale ran from the widest column at 0 to the narrowest at 4.
  const widths = ["wide", "wide", "medium", "narrow", "narrow"] as const;
  return typeof margins === "number" && Number.isInteger(margins) ? widths[margins] : undefined;
}

export function parseTypographyOverrides(raw: string | null): TypographyOverrides {
  if (!raw) return {};
  let stored: Partial<Record<TypographyField | "margins", unknown>>;
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    stored = value;
  } catch {
    return {};
  }
  const { font, fontSize, lineHeight, align, theme } = stored;
  const width = migrateReadingWidth(stored.width, stored.margins);
  const overrides: TypographyOverrides = {};
  if (font === "literata" || font === "serif" || font === "sans" || font === "publisher") overrides.font = font;
  if (typeof fontSize === "number" && fontSize >= 70 && fontSize <= 200) overrides.fontSize = fontSize;
  if (typeof lineHeight === "number" && lineHeight >= 1.2 && lineHeight <= 2.4) overrides.lineHeight = lineHeight;
  if (align === "left" || align === "justify") overrides.align = align;
  if (width) overrides.width = width;
  const themeOption = READING_THEME_OPTIONS.find((option) => option.value === theme);
  if (themeOption) overrides.theme = themeOption.value;
  return overrides;
}
