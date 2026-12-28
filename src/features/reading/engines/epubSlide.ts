import type { Rendition } from "epubjs";

/** A page drag that follows the finger. `start` returns false when this layout can't be dragged. */
export interface PageSlide {
  start: () => boolean;
  move: (dx: number) => void;
  end: (direction: 1 | -1 | 0) => void;
  /** True while a released page is still animating. */
  busy: () => boolean;
  /** Slide a whole page. During an animation the turn waits for it. False when this layout can't slide. */
  turn: (direction: 1 | -1) => boolean;
}

interface EpubManager {
  views: { all: () => { element?: HTMLElement }[] };
  layout: { delta: number; name?: string };
  container: HTMLElement;
  settings: { direction?: string; axis?: string };
  scrollTo: (x: number, y: number, silent?: boolean) => void;
}

const EASE = "cubic-bezier(0.22, 0.8, 0.24, 1)";
/** A new chapter sliding in. */
const ENTER_MS = 180;
const shift = (x: number) => `translate3d(${x}px, 0, 0)`;
const duration = (distance: number, width: number) => Math.round(Math.min(220, Math.max(110, (220 * distance) / width)));

function viewElements(manager: EpubManager) {
  return manager.views
    .all()
    .map((view) => view.element)
    .filter((element): element is HTMLElement => !!element);
}

function place(elements: HTMLElement[], x: number) {
  for (const element of elements) element.style.transform = x ? shift(x) : "";
}

function animate(elements: HTMLElement[], from: number, to: number, ms: number) {
  const running = elements.map((element) =>
    element.animate([{ transform: shift(from) }, { transform: shift(to) }], { duration: ms, easing: EASE, fill: "forwards" }),
  );
  return {
    finished: Promise.all(running.map((a) => a.finished.catch(() => undefined))),
    clear: () => running.forEach((a) => a.cancel()),
  };
}

const SHADOW_WIDTH = 22;
const SHADOW_FADE = 28;

interface EdgeShadow {
  /** Draw the shadow for chapter views shifted by `x` pixels. */
  update: (x: number) => void;
  /** Move the shadow with the views, using the timing of `animate` so the two stay together. */
  play: (from: number, to: number, ms: number) => void;
  remove: () => void;
}

/**
 * A soft shadow along the edge of the moving page. It lives outside the chapter's scrolling box, in a
 * layer clipped to the chapter's width and the page's full height, so it can never widen what epub.js measures.
 */
function createEdgeShadow(container: HTMLElement, delta: number): EdgeShadow | null {
  const parent = container.parentElement;
  if (!parent) return null;
  const clip = document.createElement("div");
  clip.setAttribute("aria-hidden", "true");
  clip.dataset.pageShadow = "";
  Object.assign(clip.style, {
    position: "absolute",
    left: `${container.offsetLeft}px`,
    top: "0",
    width: `${container.clientWidth}px`,
    bottom: "0",
    overflow: "hidden",
    pointerEvents: "none",
    zIndex: "1",
  });
  const edge = document.createElement("div");
  Object.assign(edge.style, {
    position: "absolute",
    top: "0",
    left: "0",
    width: `${SHADOW_WIDTH}px`,
    height: "100%",
    opacity: "0",
    willChange: "transform, opacity",
  });
  clip.appendChild(edge);
  parent.appendChild(clip);
  let side: "next" | "prev" | null = null;
  let motion: Animation | null = null;

  const strength = (x: number) => Math.max(0, Math.min(1, Math.min(Math.abs(x), delta - Math.abs(x)) / SHADOW_FADE));
  // Pulled left, the page's right edge leads and the shadow falls on the page coming in beside it.
  const position = (x: number) => shift(side === "next" ? delta + x : x - SHADOW_WIDTH);
  const face = (next: "next" | "prev") => {
    if (next === side) return;
    side = next;
    edge.style.background = `linear-gradient(to ${next === "next" ? "right" : "left"}, rgba(0,0,0,0.16), rgba(0,0,0,0.06) 40%, rgba(0,0,0,0))`;
  };
  const update = (x: number) => {
    const opacity = strength(x);
    edge.style.opacity = String(opacity);
    if (!opacity) return;
    face(x < 0 ? "next" : "prev");
    edge.style.transform = position(x);
  };

  const play = (from: number, to: number, ms: number) => {
    motion?.cancel();
    if (from === to) return;
    face((to || from) < 0 ? "next" : "prev");
    // The points where the shadow starts or stops fading, so it needs no work while the page moves.
    const stops = [0, SHADOW_FADE, delta - SHADOW_FADE, delta].flatMap((x) => [x, -x]);
    const between = [...new Set(stops)].filter((x) => (x - from) * (x - to) < 0);
    const frames = [from, ...between.sort((a, b) => (a - b) * Math.sign(to - from)), to].map((x) => ({
      offset: Math.abs((x - from) / (to - from)),
      transform: position(x),
      opacity: x < 0 === (side === "next") ? strength(x) : 0,
    }));
    motion = edge.animate(frames, { duration: ms, easing: EASE, fill: "forwards" });
  };

  return {
    update,
    play,
    remove: () => clip.remove(),
  };
}

/**
 * Paged, left-to-right EPUBs only. Inside a chapter the neighbouring page is already laid out beside
 * this one, so dragging the chapter's frame shows the real page under the finger. At a chapter's end
 * the page slides away and the next chapter slides in from the same side.
 */
export function createPageSlide(getRendition: () => Rendition | null, onTurn: () => void): PageSlide {
  let drag: {
    rendition: Rendition;
    manager: EpubManager;
    startLeft: number;
    delta: number;
    canNext: boolean;
    canPrev: boolean;
    atStart: boolean;
    atEnd: boolean;
    offset: number;
    elements: HTMLElement[];
    shadow: EdgeShadow | null;
  } | null = null;
  let busy = false;
  // A tap, swipe or key during an animation: one turn waits for it, rather than racing its scroll.
  let queued: 1 | -1 | 0 = 0;

  const slide: PageSlide = {
    busy: () => busy,
    turn: (direction) => {
      if (busy) {
        queued = direction;
        return true;
      }
      if (!slide.start()) return false;
      slide.end(direction);
      return true;
    },
    start: () => {
      if (busy || drag) return false;
      const rendition = getRendition();
      const manager = (rendition as unknown as { manager?: EpubManager } | null)?.manager;
      const flow = (rendition?.settings as { flow?: string } | undefined)?.flow;
      if (!rendition || !manager || flow !== "paginated") return false;
      if (manager.settings.direction === "rtl" || manager.settings.axis === "vertical" || manager.layout.name === "pre-paginated")
        return false;
      const delta = manager.layout.delta;
      const container = manager.container;
      const elements = viewElements(manager);
      if (!delta || !container || !elements.length) return false;
      const startLeft = container.scrollLeft;
      const max = container.scrollWidth - container.clientWidth;
      const location = (rendition as unknown as { location?: { atStart?: boolean; atEnd?: boolean } }).location;
      drag = {
        rendition,
        manager,
        startLeft,
        delta,
        canNext: startLeft + delta <= max + 1,
        canPrev: startLeft >= delta - 1,
        atStart: !!location?.atStart,
        atEnd: !!location?.atEnd,
        offset: 0,
        elements,
        shadow: createEdgeShadow(container, delta),
      };
      onTurn();
      return true;
    },
    move: (dx) => {
      if (!drag) return;
      // Nothing before the first page or after the last: the page gives a little, then holds.
      const blocked = (dx < 0 && drag.atEnd) || (dx > 0 && drag.atStart);
      const x = blocked ? dx * 0.2 : dx;
      drag.offset = Math.max(-drag.delta, Math.min(drag.delta, x));
      place(drag.elements, drag.offset);
      drag.shadow?.update(drag.offset);
    },
    end: (direction) => {
      const d = drag;
      drag = null;
      if (!d) return;
      busy = true;
      void (async () => {
        try {
          const from = d.offset;
          place(d.elements, 0);
          if (!direction || (direction === 1 && d.atEnd) || (direction === -1 && d.atStart)) {
            const ms = duration(Math.abs(from), d.delta);
            const back = animate(d.elements, from, 0, ms);
            d.shadow?.play(from, 0, ms);
            await back.finished;
            back.clear();
            return;
          }
          const to = -direction * d.delta;
          const ms = duration(Math.abs(to - from), d.delta);
          const out = animate(d.elements, from, to, ms);
          d.shadow?.play(from, to, ms);
          await out.finished;
          if (direction === 1 ? d.canNext : d.canPrev) {
            // Same frame: move the chapter by a page and drop the drag offset, so nothing jumps.
            d.manager.scrollTo(d.startLeft + direction * d.delta, 0, true);
            out.clear();
            await d.rendition.reportLocation();
            return;
          }
          // The old page stays off screen until the next chapter is ready to slide in.
          await (direction === 1 ? d.rendition.next() : d.rendition.prev());
          out.clear();
          const incoming = viewElements(d.manager);
          const enter = animate(incoming, direction * d.delta, 0, ENTER_MS);
          d.shadow?.play(direction * d.delta, 0, ENTER_MS);
          await enter.finished;
          enter.clear();
        } catch (error) {
          place(d.elements, 0);
          console.warn("Could not turn the page", error);
        } finally {
          d.shadow?.remove();
          busy = false;
          const next = queued;
          queued = 0;
          if (next && !slide.turn(next)) void (next === 1 ? getRendition()?.next() : getRendition()?.prev());
        }
      })();
    },
  };
  return slide;
}
