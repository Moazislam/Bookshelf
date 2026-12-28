/** A CSS time in milliseconds. The production build shortens `180ms` to `.18s`, so the unit matters. */
export function cssMs(time: string): number {
  return parseFloat(time) * (time.trim().endsWith("ms") ? 1 : 1000) || 0;
}

/** The app's normal motion, for `Element.animate`. */
export function motionTiming(element: Element) {
  const style = getComputedStyle(element);
  return { duration: cssMs(style.getPropertyValue("--motion-normal")), easing: style.getPropertyValue("--motion-ease").trim() || "ease" };
}
