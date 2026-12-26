import type { KeyboardEvent } from "react";

/** Arrow, Home and End movement for a chart that is a single tab stop. Returns the next index, or undefined. */
export function chartKeyTarget(event: KeyboardEvent, index: number, count: number, steps: Record<string, number>) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const next = event.key === "Home" ? 0 : event.key === "End" ? count - 1 : event.key in steps ? index + steps[event.key] : undefined;
  if (next === undefined) return;
  event.preventDefault();
  return next >= 0 && next < count ? next : undefined;
}
