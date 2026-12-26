import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { androidHaptic } from "@/services/androidSystem";

/** Matches --motion-normal and --motion-ease. */
const SLIDE: KeyframeAnimationOptions = { duration: 220, easing: "cubic-bezier(0.2, 0.75, 0.25, 1)" };
/** Movement before a press becomes a drag. */
const SLOP = 4;
/** Distance from the edge of the page where a drag starts to scroll it, and the fastest step per frame. */
const EDGE = 72;
const STEP = 14;

type Row = { top: number; height: number };

/** Where a dragged row lands: it passes a neighbour once its leading edge crosses the neighbour's middle. */
export function dropIndex(rows: Row[], from: number, offset: number) {
  const top = rows[from].top + offset;
  const bottom = top + rows[from].height;
  let to = from;
  rows.forEach((row, i) => {
    const middle = row.top + row.height / 2;
    if (i > from && bottom > middle) to++;
    if (i < from && top < middle) to--;
  });
  return to;
}

/**
 * Drag to reorder a list, with rows that slide to their new places. Give each `li` a `data-row` id.
 *
 * A mouse can drag anywhere on a row. A finger or pen only drags `[data-drag-handle]`, which needs `touch-action: none`,
 * so a swipe on the rest of the row still scrolls the page. During a drag only styles change; `onMove` runs on the drop.
 */
export function useSortableRows(ids: string[], reduced: boolean, onMove: (id: string, index: number) => void) {
  const list = useRef<HTMLOListElement>(null);
  const before = useRef<{ tops: Map<string, number>; focus: { element: HTMLElement; index: number } | null } | null>(null);
  const cancel = useRef<(() => void) | null>(null);
  const rows = () => [...(list.current?.querySelectorAll<HTMLElement>(":scope > [data-row]") ?? [])];

  /** Remember where the rows are on screen. Call it just before the order changes. */
  const capture = useCallback(() => {
    if (before.current) return;
    const origin = list.current?.getBoundingClientRect().top ?? 0;
    const all = rows();
    const tops = new Map(all.map((row) => [row.dataset.row!, row.getBoundingClientRect().top - origin]));
    const element = document.activeElement;
    const index = all.findIndex((row) => row.contains(element));
    before.current = { tops, focus: element instanceof HTMLElement && index >= 0 ? { element, index } : null };
  }, []);

  const settle = useCallback(() => {
    const last = before.current;
    before.current = null;
    if (!last || !list.current) return;
    // React moves rows in the page, which can drop the focus. A button that is now disabled passes it to its neighbour,
    // and a row that has left the list passes it to the row in its place.
    if (last.focus) {
      const { element, index } = last.focus;
      const target = !element.isConnected
        ? rows()
            .slice(0, index + 1)
            .at(-1)
            ?.querySelector<HTMLElement>("a")
        : element.matches(":disabled")
          ? element.parentElement?.querySelector<HTMLElement>("button:not(:disabled)")
          : element;
      if (target !== document.activeElement) target?.focus({ preventScroll: true });
    }
    if (reduced) return;
    const origin = list.current.getBoundingClientRect().top;
    const moves = rows().map((row) => {
      row.getAnimations().forEach((animation) => animation.id === "sortable" && animation.cancel());
      return { row, from: last.tops.get(row.dataset.row!), to: row.getBoundingClientRect().top - origin };
    });
    for (const { row, from, to } of moves) {
      if (from !== undefined && Math.abs(from - to) < 1) continue;
      const start = from === undefined ? { opacity: 0 } : { transform: `translateY(${from - to}px)` };
      row.animate([start, {}], { ...SLIDE, id: "sortable" });
    }
  }, [reduced]);

  const order = ids.join("\n");
  // The list changed under a drag, for example because a book was deleted.
  useLayoutEffect(() => cancel.current?.(), [order]);
  // Every render: a change below the fold leaves the rows shown here as they were.
  useLayoutEffect(settle);
  useEffect(() => () => cancel.current?.(), []);

  const onPointerDown = (event: React.PointerEvent<HTMLElement>) => {
    const target = event.target as HTMLElement;
    const row = target.closest<HTMLElement>("[data-row]");
    if (!row || !event.isPrimary || event.button !== 0 || cancel.current) return;
    if (event.pointerType === "mouse" ? target.closest("button") : !target.closest("[data-drag-handle]")) return;

    const all = rows();
    const from = all.indexOf(row);
    const scroller = document.getElementById("main-scroll");
    const { pointerId, clientY: startY } = event;
    const startScroll = scroller?.scrollTop ?? 0;
    let y = startY;
    let to = from;
    let sizes: Row[] | undefined;
    let frame = 0;
    let leftEdge = false;

    const place = () => {
      if (!sizes) return;
      const end = sizes[sizes.length - 1];
      const offset = Math.max(
        sizes[0].top - sizes[from].top,
        Math.min(y - startY + (scroller?.scrollTop ?? 0) - startScroll, end.top + end.height - sizes[from].top - sizes[from].height),
      );
      const next = dropIndex(sizes, from, offset);
      if (next !== to) androidHaptic();
      to = next;
      all.forEach((el, i) => {
        const shift = i === from ? offset : i > from && i <= to ? -sizes![from].height : i < from && i >= to ? sizes![from].height : 0;
        el.style.transform = shift ? `translateY(${shift}px)` : "";
      });
    };
    const scrollAtEdge = () => {
      if (scroller) {
        const box = scroller.getBoundingClientRect();
        const covered = parseFloat(getComputedStyle(scroller).scrollPaddingBottom) || 0;
        const above = box.top + EDGE - y;
        const below = y - (box.bottom - covered - EDGE);
        // Picking up a row that is already near an edge shouldn't scroll until it moves towards it.
        leftEdge ||= above <= 0 && below <= 0;
        const past = above > 0 && (leftEdge || y < startY) ? -above : below > 0 && (leftEdge || y > startY) ? below : 0;
        if (past) {
          const was = scroller.scrollTop;
          scroller.scrollTop += Math.max(-STEP, Math.min(STEP, (past / EDGE) * STEP));
          if (scroller.scrollTop !== was) place();
        }
      }
      frame = requestAnimationFrame(scrollAtEdge);
    };
    const begin = () => {
      sizes = all.map((el) => ({ top: el.offsetTop, height: el.offsetHeight }));
      row.dataset.dragging = "";
      for (const el of all) if (el !== row) el.style.transition = "transform var(--motion-normal) var(--motion-ease)";
      androidHaptic("longPress");
      frame = requestAnimationFrame(scrollAtEdge);
    };
    /** Letting go over a book's link isn't a click on it. When a drag ends early, letting go is still to come. */
    const ignoreClick = (released: boolean) => {
      const swallow = (e: MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
      };
      const done = () => {
        window.removeEventListener("pointerup", done);
        window.removeEventListener("pointercancel", done);
        setTimeout(() => window.removeEventListener("click", swallow, true));
      };
      window.addEventListener("click", swallow, { capture: true, once: true });
      if (released) return done();
      window.addEventListener("pointerup", done);
      window.addEventListener("pointercancel", done);
    };
    const stop = () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", abort);
      window.removeEventListener("keydown", key, true);
      cancel.current = null;
      delete row.dataset.dragging;
      for (const el of all) el.style.transition = el.style.transform = "";
    };
    const move = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      // The button was let go where the page could not see it.
      if (!e.buttons) return finish(false);
      y = e.clientY;
      if (!sizes) {
        if (Math.abs(y - startY) < SLOP) return;
        begin();
      }
      place();
    };
    const finish = (commit: boolean, released = true) => {
      if (!sizes) return stop();
      capture();
      stop();
      if (commit && to !== from) onMove(row.dataset.row!, to);
      else settle();
      ignoreClick(released);
    };
    const up = (e: PointerEvent) => e.pointerId === pointerId && finish(true);
    const abort = (e: PointerEvent) => e.pointerId === pointerId && finish(false);
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !sizes) return;
      e.preventDefault();
      e.stopPropagation();
      finish(false, false);
    };
    cancel.current = () => {
      if (sizes) ignoreClick(false);
      stop();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", abort);
    window.addEventListener("keydown", key, true);
  };

  return { list, capture, onPointerDown };
}
