import { useCallback, useLayoutEffect, useRef, type RefObject } from "react";

/**
 * Slides one shared background behind the selected item of a group.
 *
 * The container must be positioned, and the indicator must be `absolute left-0 top-0` inside it. Offsets are physical,
 * so right-to-left and wrapped rows need no special case. The CSS transition timing comes from the indicator's classes.
 * It slides when `active` changes and jumps when the layout changes (resize, text size, first paint).
 */
export function useGlide(
  container: RefObject<HTMLElement | null>,
  indicator: RefObject<HTMLElement | null>,
  /** Identifies the selected item. */
  active: string | null,
  /** Selector, inside the container, for the element the indicator sits behind. */
  selector: string,
) {
  const placed = useRef({ geometry: "", active: null as string | null });
  const place = useCallback(() => {
    const el = indicator.current;
    if (!el) return;
    const target = container.current?.querySelector<HTMLElement>(selector);
    const { offsetLeft: x = 0, offsetTop: y = 0, offsetWidth: width = 0, offsetHeight: height = 0 } = target ?? {};
    const geometry = [x, y, width, height].join();
    const last = placed.current;
    if (geometry === last.geometry) {
      last.active = active;
      return;
    }
    const slide = !!width && last.active !== null && last.active !== active && !last.geometry.endsWith("0,0");
    el.style.transitionProperty = slide ? "translate, width, height" : "none";
    el.style.translate = `${x}px ${y}px`;
    el.style.width = `${width}px`;
    el.style.height = `${height}px`;
    el.style.visibility = width ? "" : "hidden";
    placed.current = { geometry, active };
  }, [container, indicator, active, selector]);

  // Every render: labels and options can change without the selection changing.
  useLayoutEffect(place);
  useLayoutEffect(() => {
    const root = container.current;
    if (!root || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(place);
    observer.observe(root);
    for (const child of root.children) if (child !== indicator.current) observer.observe(child);
    return () => observer.disconnect();
  }, [container, indicator, place]);
}
