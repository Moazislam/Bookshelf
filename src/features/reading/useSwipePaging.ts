import { useEffect, useRef, type RefObject } from "react";
import { PDF_DOUBLE_TAP_MS } from "./engines/pdf/gestureTiming";
import { useReader } from "./store";

interface PagingOptions {
  active: boolean;
  paginated: boolean;
  epub: boolean;
  framed?: boolean;
  pdf: boolean;
  onCenterTap: () => void;
}

const controls = "button, input, select, textarea, label, summary, [contenteditable], [role='button'], [role='slider']";

function isAnnotating(doc: Document) {
  const { selection, activeHighlight } = useReader.getState();
  return selection || activeHighlight || doc.getSelection()?.isCollapsed === false;
}

function canPanHorizontally(target: Element, host: HTMLElement) {
  for (let el: Element | null = target; el && el !== host; el = el.parentElement) {
    if (el.scrollWidth <= el.clientWidth + 2) continue;
    const overflow = el.ownerDocument.defaultView?.getComputedStyle(el).overflowX;
    if (overflow === "auto" || overflow === "scroll") return true;
  }
  return false;
}

export function useSwipePaging(surface: RefObject<HTMLElement | null>, { active, paginated, epub, framed = epub, pdf, onCenterTap }: PagingOptions) {
  const centerTap = useRef(onCenterTap);
  centerTap.current = onCenterTap;

  useEffect(() => {
    const host = surface.current;
    if (!host || !active) return;

    let start: { x: number; y: number; id: number; at: number; target: Element; moved: boolean } | undefined;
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
      const target = node?.nodeType === Node.ELEMENT_NODE ? node as Element : node?.parentElement;
      if (!target || target.closest(controls) || event.touches.length !== 1 || isZoomed() || isAnnotating(target.ownerDocument)) return;
      const t = event.touches[0];
      start = { x: t.clientX, y: t.clientY, id: t.identifier, at: performance.now(), target, moved: false };
    };
    const onMove = (event: TouchEvent) => {
      if (event.touches.length !== 1) start = undefined;
      if (!start) return;
      const t = event.touches[0];
      if (Math.hypot(t.clientX - start.x, t.clientY - start.y) > 10) start.moved = true;
    };
    const onEnd = (event: TouchEvent) => {
      const gesture = start;
      start = undefined;
      // PDF zoom handles touchend on the inner scroller before it bubbles here.
      if (pdf && event.defaultPrevented) {
        cancelTap();
        return;
      }
      if (!gesture || event.touches.length || isZoomed() || isAnnotating(gesture.target.ownerDocument)) return;
      const t = Array.from(event.changedTouches).find((touch) => touch.identifier === gesture.id);
      if (!t) return;
      const dx = t.clientX - gesture.x, dy = t.clientY - gesture.y;
      const elapsed = performance.now() - gesture.at;
      if (elapsed < 300 && !gesture.moved && Math.hypot(dx, dy) <= 10 && !gesture.target.closest("a[href]")) tap = gesture;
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
      const engine = useReader.getState().engine;
      if (dx < 0) engine?.next();
      else engine?.prev();
    };
    const onCancel = () => { start = tap = undefined; };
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
      pendingTap = () => {
        if (isZoomed() || isAnnotating(doc)) return;
        // ComicEngine already uses the outer 30% on each side for page turns.
        if (x >= 0.3 && x <= 0.7 && y >= 0.15 && y <= 0.85) centerTap.current();
        else if (epub && paginated && x < 0.14) useReader.getState().engine?.prev();
        else if (epub && paginated && x > 0.86) useReader.getState().engine?.next();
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
        frames.set(frame, { stop: () => { events?.abort(); frame.removeEventListener("load", attach); } });
      }
    };
    const observer = framed ? new MutationObserver(syncFrames) : null;
    if (observer) {
      syncFrames();
      observer.observe(host, { childList: true, subtree: true });
    }

    return () => {
      cancelTap();
      root.abort();
      observer?.disconnect();
      for (const { stop } of frames.values()) stop();
    };
  }, [surface, active, paginated, epub, framed, pdf]);
}
