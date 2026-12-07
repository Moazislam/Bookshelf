export type LayoutDirection = "ltr" | "rtl";
export type LayoutDirectionPreference = LayoutDirection | "auto";

export function normalizeLayoutDirection(value: unknown): LayoutDirectionPreference {
  return value === "ltr" || value === "rtl" ? value : "auto";
}

export function resolveLayoutDirection(preference: LayoutDirectionPreference, language?: string): LayoutDirection {
  if (preference !== "auto") return preference;
  // Sorani is tagged ckb. Kurdish tagged ku only opts in with the Arabic script.
  return /^(ar|he|iw|fa|ur|ps|sd|ckb|ku-arab|ug|dv|yi)(-|$)/i.test(language?.trim().replaceAll("_", "-") ?? "") ? "rtl" : "ltr";
}
