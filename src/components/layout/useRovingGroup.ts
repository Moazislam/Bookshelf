import { useLayoutEffect, useRef } from "react";

/** Keep one stop in a desktop group, including when controls appear or disappear. */
export function useRovingGroup(enabled: boolean) {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const root = ref.current;
    if (!enabled || !root) return;
    const originals = new Map<HTMLElement, string | null>();
    let active: HTMLElement | undefined;
    const update = () => {
      const items = [...root.querySelectorAll<HTMLElement>("a[href], button:not(:disabled)")].filter(
        (el) => el.getClientRects().length && !el.closest('[role="dialog"],[role="menu"],[inert]'),
      );
      if (!active || !items.includes(active)) active = items[0];
      for (const el of items) {
        if (!originals.has(el)) originals.set(el, el.getAttribute("tabindex"));
        el.tabIndex = el === active ? 0 : -1;
      }
      for (const el of originals.keys()) if (!root.contains(el)) originals.delete(el);
      return items;
    };
    const focus = (event: FocusEvent) => {
      if (event.target instanceof HTMLElement) {
        active = event.target;
        update();
      }
    };
    const move = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
      const forward = getComputedStyle(root).direction === "rtl" ? -1 : 1;
      const step: Record<string, number> = { ArrowUp: -1, ArrowDown: 1, ArrowRight: forward, ArrowLeft: -forward };
      if (!(event.key in step)) return;
      const items = update();
      const index = items.indexOf(event.target as HTMLElement);
      if (index < 0) return;
      event.preventDefault();
      items[(index + step[event.key] + items.length) % items.length].focus();
    };
    const observer = new MutationObserver(update);
    observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["disabled", "hidden"] });
    root.addEventListener("focusin", focus);
    root.addEventListener("keydown", move);
    window.addEventListener("resize", update);
    update();
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", update);
      root.removeEventListener("focusin", focus);
      root.removeEventListener("keydown", move);
      for (const [el, value] of originals) {
        if (value === null) el.removeAttribute("tabindex");
        else el.setAttribute("tabindex", value);
      }
    };
  }, [enabled]);
  return ref;
}
