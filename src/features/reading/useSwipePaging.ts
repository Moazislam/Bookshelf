import { useEffect, useRef, type RefObject } from "react";
import type { PageSlide } from "./engines/epubSlide";
import { PDF_DOUBLE_TAP_MS } from "./engines/pdf/gestureTiming";
import { useReader } from "./store";

interface PagingOptions {
  active: boolean;
  paginated: boolean;
  epub: boolean;
  framed?: boolean;
  pdf: boolean;
  /** Paged EPUB: the page follows the finger and slides away (the Slide page turn). */
  slide?: boolean;
  /** Whether the book continues on the left right now. Defaults to the direction epub.js set on its container. */
  rtl?: () => boolean;
  onCenterTap: () => void;
}

const controls = "button, input, select, textarea, label, summary, [contenteditable], [role='button'], [role='slider']";

function isAnnotating(doc: Document) {
  const { selection, activeHighlight } = useReader.getState();
  return selection || activeHighlight || doc.getSelection()?.isCollapsed === false;
}

export function canPanHorizontally(target: Element, host: HTMLElement) {
  for (let el: Element | null = target; el && el !== host; el = el.parentElement) {
    if (el.scrollWidth <= el.clientWidth + 2) continue;
    const doc: Document = el.ownerDocument;
    const view: Window | null = doc.defaultView;
    // While the root's overflow is visible, the body's overflow belongs to the viewport, and the body
    // itself never scrolls. epub.js sets overflow-y: hidden on chapter bodies, so their overflow-x
    // reads as auto although nothing pans. The root element is checked as the viewport.
    const rootVisible = view?.getComputedStyle(doc.documentElement).overflowX === "visible";
    if (el === doc.body && rootVisible) continue;
    const owner = el === doc.documentElement && rootVisible && doc.body ? doc.body : el;
    const overflow = view?.getComputedStyle(owner).overflowX;
    if (overflow === "auto" || overflow === "scroll") return true;
  }
  return false;
}

export function useSwipePaging(
  surface: RefObject<HTMLElement | null>,
  { active, paginated, epub, framed = epub, pdf, slide = false, rtl, onCenterTap }: PagingOptions,
) {
  const centerTap = useRef(onCenterTap);
  centerTap.current = onCenterTap;
  const readsRtl = useRef(rtl);
  readsRtl.current = rtl;

  useEffect(() => {
    const host = surface.current;
    if (!host || !active) return;

    // Screen coordinates track the drag: the frame under the finger moves with the page.
    let start:
      | {
          x: number;
          y: number;
          sx: number;
          slideX?: number;
          id: number;
          at: number;
          target: Element;
          moved: boolean;
          lastX: number;
          lastAt: number;
          v: number;
        }
      | undefined;
    let dragging = false;
    // The drag keeps the slide it started with, even if the engine is replaced mid-gesture.
    let dragSlide: PageSlide | undefined;
    const engineSlide = () => (slide && epub && paginated ? useReader.getState().engine?.swipe : undefined);
    const endDrag = (direction: 1 | -1 | 0) => {
      if (!dragging) return;
      dragging = false;
      dragSlide?.end(direction);
      dragSlide = undefined;
    };
    /** A right-to-left book continues on the left, so a swipe or edge tap toward that side goes forward. */
    const forward = (physical: 1 | -1): 1 | -1 => {
      const mirrored = readsRtl.current ? readsRtl.current() : epub && host.querySelector(".epub-container")?.getAttribute("dir") === "rtl";
      return mirrored ? (physical === 1 ? -1 : 1) : physical;
    };
    /** A page turn from a tap: slide the whole page when the Slide turn is on. */
    const turn = (direction: 1 | -1) => {
      if (engineSlide()?.turn(direction)) return;
      if (direction === 1) useReader.getState().engine?.next();
      else useReader.getState().engine?.prev();
    };
    const edgeTurn = (x: number) => (x < 0.14 ? forward(-1) : x > 0.86 ? forward(1) : 0);
    let tap: typeof start;
    let tapTimer: ReturnType<typeof setTimeout> | undefined;
    let pendingTap: (() => void) | undefined;
    const cancelTap = () => {
      clearTimeout(tapTimer);
      pendingTap = undefined;
    };
    const runTap = () => {
      const action = pendingTap;
      cancelTap();
      action?.();
    };
    const isZoomed = () => (window.visualViewport?.scale ?? 1) > 1.01;
    const onStart = (event: TouchEvent) => {
      start = tap = undefined;
      if (!pdf) cancelTap();
      const node = event.target as Node | null;
      const target = node?.nodeType === Node.ELEMENT_NODE ? (node as Element) : node?.parentElement;
      if (!target || target.closest(controls) || event.touches.length !== 1 || isZoomed() || isAnnotating(target.ownerDocument)) return;
      const t = event.touches[0];
      const at = performance.now();
      start = { x: t.clientX, y: t.clientY, sx: t.screenX, id: t.identifier, at, target, moved: false, lastX: t.screenX, lastAt: at, v: 0 };
      // A moving chapter changes clientX under a stationary finger and can suppress the click.
      if (engineSlide()?.busy()) {
        const frame = target.ownerDocument.defaultView?.frameElement?.getBoundingClientRect();
        const box = host.getBoundingClientRect();
        start.slideX = (t.clientX + (frame?.left ?? 0) - box.left) / box.width;
      }
    };
    const onMove = (event: TouchEvent) => {
      if (event.touches.length !== 1) {
        endDrag(0);
        start = undefined;
      }
      if (!start) return;
      const t = event.touches[0];
      const dx = t.screenX - start.sx;
      if (!dragging && Math.hypot(start.slideX === undefined ? t.clientX - start.x : dx, t.clientY - start.y) > 10) start.moved = true;
      if (!dragging && start.moved && Math.abs(dx) > 12 && Math.abs(dx) > 1.4 * Math.abs(t.clientY - start.y)) {
        const target = start.target;
        if (!isZoomed() && !isAnnotating(target.ownerDocument) && !canPanHorizontally(target, host)) {
          const pageSlide = engineSlide();
          dragging = pageSlide?.start() ?? false;
          if (dragging) {
            dragSlide = pageSlide;
            cancelTap();
          }
        }
      }
      if (!dragging) return;
      const now = performance.now();
      if (now > start.lastAt) start.v = (t.screenX - start.lastX) / (now - start.lastAt);
      start.lastX = t.screenX;
      start.lastAt = now;
      dragSlide?.move(dx);
    };
    const onEnd = (event: TouchEvent) => {
      const gesture = start;
      start = undefined;
      if (dragging) {
        const t = gesture && Array.from(event.changedTouches).find((touch) => touch.identifier === gesture.id);
        if (event.cancelable) event.preventDefault();
        if (!gesture || !t) return endDrag(0);
        const dx = t.screenX - gesture.sx;
        // Past about a fifth of the page, or a quick flick the same way, turns it.
        const flick = Math.abs(gesture.v) > 0.45 && Math.sign(gesture.v) === Math.sign(dx) && Math.abs(dx) > 24;
        const far = Math.abs(dx) > host.clientWidth * 0.22;
        return endDrag(far || flick ? (dx < 0 ? 1 : -1) : 0);
      }
      // PDF zoom handles touchend on the inner scroller before it bubbles here.
      if (pdf && event.defaultPrevented) {
        cancelTap();
        return;
      }
      if (!gesture || event.touches.length || isZoomed() || isAnnotating(gesture.target.ownerDocument)) return;
      const t = Array.from(event.changedTouches).find((touch) => touch.identifier === gesture.id);
      if (!t) return;
      const dx = gesture.slideX === undefined ? t.clientX - gesture.x : t.screenX - gesture.sx,
        dy = t.clientY - gesture.y;
      const elapsed = performance.now() - gesture.at;
      if (elapsed < 300 && !gesture.moved && Math.hypot(dx, dy) <= 10 && !gesture.target.closest("a[href]")) {
        const direction = gesture.slideX === undefined ? 0 : edgeTurn(gesture.slideX);
        if (direction) {
          if (event.cancelable) event.preventDefault();
          turn(direction);
          return;
        }
        tap = gesture;
      }
      if (!paginated || elapsed > 600 || Math.abs(dx) <= 50 || Math.abs(dx) <= 1.4 * Math.abs(dy)) return;

      // A PDF preview transform is active during zoom. An oversized page may also
      // extend beyond both sides of its centered scroller, so inspect its width.
      const viewport = host.firstElementChild;
      if (pdf && viewport) {
        const page = viewport.querySelector(".pdf-page");
        const preview = viewport.firstElementChild as HTMLElement | null;
        if (preview?.style.transform || (page && page.getBoundingClientRect().width > viewport.clientWidth + 2)) return;
      }
      if (canPanHorizontally(gesture.target, host)) return;
      if (event.cancelable) event.preventDefault();
      turn(forward(dx < 0 ? 1 : -1));
    };
    const onCancel = () => {
      endDrag(0);
      start = tap = undefined;
    };
    const onClick = (event: MouseEvent) => {
      const gesture = tap;
      tap = undefined;
      if (!gesture || performance.now() - gesture.at > 600 || Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) > 20) return;
      const doc = gesture.target.ownerDocument;
      const frame = doc.defaultView?.frameElement?.getBoundingClientRect();
      const box = host.getBoundingClientRect();
      const x = (event.clientX + (frame?.left ?? 0) - box.left) / box.width;
      const y = (event.clientY + (frame?.top ?? 0) - box.top) / box.height;
      // Two clicks here are separate taps. A recognised double tap is cancelled above.
      runTap();
      // Start the EPUB turn now so an immediate second touch can't cancel it before the timer fires.
      const direction = epub && paginated && edgeTurn(x);
      if (direction) {
        if (!isZoomed() && !isAnnotating(doc)) turn(direction);
        return;
      }
      pendingTap = () => {
        if (isZoomed() || isAnnotating(doc)) return;
        // ComicEngine already uses the outer 30% on each side for page turns.
        if (x >= 0.3 && x <= 0.7 && y >= 0.15 && y <= 0.85) centerTap.current();
      };
      tapTimer = setTimeout(runTap, pdf ? PDF_DOUBLE_TAP_MS : 0);
    };

    const listen = (target: HTMLElement | Document, signal: AbortSignal) => {
      target.addEventListener("touchstart", onStart as EventListener, { passive: true, signal });
      target.addEventListener("touchmove", onMove as EventListener, { passive: true, signal });
      target.addEventListener("touchend", onEnd as EventListener, { passive: false, signal });
      target.addEventListener("touchcancel", onCancel, { signal });
      target.addEventListener("click", onClick as EventListener, { signal });
    };
    const root = new AbortController();
    listen(host, root.signal);

    // Touch events stay inside same-origin reading frames, and the engine can
    // replace a frame or its document as it renders new content.
    const frames = new Map<HTMLIFrameElement, { stop: () => void }>();
    const syncFrames = () => {
      for (const [frame, { stop }] of frames) {
        if (host.contains(frame)) continue;
        stop();
        frames.delete(frame);
      }
      for (const frame of host.querySelectorAll("iframe")) {
        if (frames.has(frame)) continue;
        let events: AbortController | undefined;
        const attach = () => {
          events?.abort();
          events = new AbortController();
          if (frame.contentDocument) listen(frame.contentDocument, events.signal);
        };
        frame.addEventListener("load", attach);
        attach();
        frames.set(frame, {
          stop: () => {
            events?.abort();
            frame.removeEventListener("load", attach);
          },
        });
      }
    };
    const observer = framed ? new MutationObserver(syncFrames) : null;
    if (observer) {
      syncFrames();
      observer.observe(host, { childList: true, subtree: true });
    }

    return () => {
      endDrag(0);
      cancelTap();
      root.abort();
      observer?.disconnect();
      for (const { stop } of frames.values()) stop();
    };
  }, [surface, active, paginated, epub, framed, pdf, slide]);
}
