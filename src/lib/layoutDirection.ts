export type LayoutDirection = "ltr" | "rtl";
export type LayoutDirectionPreference = LayoutDirection | "auto";

// Left to right is the default while the interface is English only: in RTL, English
// sentences that start or end with a number get reordered. Auto stays available.
export function normalizeLayoutDirection(value: unknown): LayoutDirectionPreference {
  return value === "auto" || value === "rtl" ? value : "ltr";
}

export function resolveLayoutDirection(preference: LayoutDirectionPreference, language?: string): LayoutDirection {
  if (preference !== "auto") return preference;
  // Sorani is tagged ckb. Kurdish tagged ku only opts in with the Arabic script.
  return /^(ar|he|iw|fa|ur|ps|sd|ckb|ku-arab|ug|dv|yi)(-|$)/i.test(language?.trim().replaceAll("_", "-") ?? "") ? "rtl" : "ltr";
}
