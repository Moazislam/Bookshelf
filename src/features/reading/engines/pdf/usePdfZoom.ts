import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { PDF_DOUBLE_TAP_MS } from "./gestureTiming";
import { anchorScroll, clampZoom, CSS_PIXELS_PER_POINT, nextStep, type Point, type ZoomAnchor, type ZoomMode } from "./zoomMath";

const GESTURE_IDLE = 250;
const WHEEL_REBASE_DISTANCE = 24;
const ANIMATION_DURATION = 180;
const HUD_DURATION = 800;
const TAP_INTERVAL = 300;
const TAP_SLOP = 12;

type Input = "wheel" | "touch" | "webkit" | "discrete";

export interface PdfZoomCommit extends ZoomAnchor {
  page: number | null;
  targetFocal: Point;
  zoom: ZoomMode;
}

interface Gesture extends PdfZoomCommit {
  input: Input;
  stageOrigin: Point;
  lastInput: number;
}

interface Options {
  enabled: boolean;
  scrollRef: RefObject<HTMLDivElement | null>;
  contentRef: RefObject<HTMLDivElement | null>;
  scale: number;
  zoom: ZoomMode;
  scaleForZoom: (zoom: ZoomMode) => number;
  onCommit: (zoom: ZoomMode) => void;
}

type WebKitGesture = Event & { scale?: number; clientX?: number; clientY?: number };
type Tap = { point: Point; time: number; page: Element };

const initialInput = {
  previewFrame: 0,
  settleTimer: undefined as ReturnType<typeof setTimeout> | undefined,
  hudTimer: undefined as ReturnType<typeof setTimeout> | undefined,
  pinchDistance: 1,
  pinchScale: 1,
  webKitScale: 1,
  pointer: null as Point | null,
  selectedAtMouseDown: false,
  suppressTap: false,
  tapStart: null as Tap | null,
  lastTap: null as Tap | null,
  touchZoomTime: -Infinity,
};

function clearPreview(content: HTMLDivElement) {
  content.style.transition = "";
  content.style.transform = "";
  content.style.transformOrigin = "";
}

function distance(a: Point, b: Point) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function touchPoint(touch: Touch): Point {
  return { x: touch.clientX, y: touch.clientY };
}

function touchGeometry(touches: TouchList) {
  const a = touchPoint(touches[0]);
  const b = touchPoint(touches[1]);
  return { point: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, distance: distance(a, b) };
}

function hasSelection() {
  const selection = window.getSelection();
  return !!selection && !selection.isCollapsed;
}

function zoomTapPage(event: Event) {
  const target = event.target;
  if (!(target instanceof Element) || target.closest("[data-pdf-annotation-action]")) return null;
  return target.closest("[data-page]");
}

function pageAt(content: HTMLDivElement, x: number, y: number): HTMLElement | null {
  const exact = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-page]");
  if (exact && content.contains(exact)) return exact;

  // Gaps and margins are anchored to the nearest page so fixed gaps do not accumulate on commit.
  let nearest: HTMLElement | null = null;
  let minDistance = Infinity;
  for (const page of content.querySelectorAll<HTMLElement>("[data-page]")) {
    const rect = page.getBoundingClientRect();
    const gap = Math.hypot(Math.max(rect.left - x, x - rect.right, 0), Math.max(rect.top - y, y - rect.bottom, 0));
    if (gap < minDistance) {
      nearest = page;
      minDistance = gap;
    }
  }
  return nearest;
}

export function usePdfZoom(options: Options) {
  const { enabled, scrollRef, contentRef } = options;
  const latest = useRef(options);
  const gesture = useRef<Gesture | null>(null);
  const commitAnchor = useRef<PdfZoomCommit | null>(null);
  const focalPage = useRef<number | null>(null);
  const actions = useRef<{ requestZoom: (zoom: ZoomMode, focal?: Point) => void; zoomBy: (dir: 1 | -1 | 0) => void } | null>(null);
  const input = useRef({ ...initialInput });
  const [hud, setHud] = useState<number | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [previewRange, setPreviewRange] = useState<{ top: number; bottom: number } | null>(null);

  useLayoutEffect(() => {
    latest.current = options;
  });

  const requestZoom = useCallback((zoom: ZoomMode, focal?: Point) => actions.current?.requestZoom(zoom, focal), []);
  const zoomBy = useCallback((dir: 1 | -1 | 0) => actions.current?.zoomBy(dir), []);
  const cancelZoom = useCallback(() => {
    const state = input.current;
    cancelAnimationFrame(state.previewFrame);
    state.previewFrame = 0;
    clearTimeout(state.settleTimer);
    clearTimeout(state.hudTimer);
    state.settleTimer = state.hudTimer = undefined;
    state.tapStart = state.lastTap = null;
    // Keep suppressing native touch handling until the fingers from a canceled pinch lift.
    const content = contentRef.current;
    if (content && (gesture.current || commitAnchor.current)) clearPreview(content);
    gesture.current = null;
    commitAnchor.current = null;
    focalPage.current = null;
    setPreviewing(false);
    setPreviewRange(null);
    setHud(null);
  }, [contentRef]);

  // The engine measures virtual rows first and resolves the anchor's new origin from the new layout.
  const finishCommit = useCallback(
    (resolveOffset: (page: number | null) => Point | undefined, applyScroll?: (position: Point) => void) => {
      const anchor = commitAnchor.current;
      const scroll = scrollRef.current;
      const content = contentRef.current;
      if (!anchor || !scroll || !content || latest.current.zoom !== anchor.zoom) return;
      const offset = anchorScroll({ ...anchor, nextScale: latest.current.scale, nextContentOffset: resolveOffset(anchor.page) });
      clearPreview(content);
      commitAnchor.current = null;
      if (applyScroll) applyScroll({ x: offset.scrollLeft, y: offset.scrollTop });
      else {
        scroll.scrollLeft = offset.scrollLeft;
        scroll.scrollTop = offset.scrollTop;
      }
    },
    [contentRef, scrollRef],
  );

  useLayoutEffect(() => {
    const scroll = scrollRef.current;
    const content = contentRef.current;
    if (!enabled || !scroll || !content) return;

    const state = input.current;

    const viewportOrigin = () => {
      const rect = scroll.getBoundingClientRect();
      return { x: rect.left + scroll.clientLeft, y: rect.top + scroll.clientTop };
    };
    const viewportPoint = (client: Point) => {
      const origin = viewportOrigin();
      return { x: client.x - origin.x, y: client.y - origin.y };
    };
    const centre = () => ({ x: scroll.clientWidth / 2, y: scroll.clientHeight / 2 });

    const begin = (input: Input, targetFocal: Point): Gesture | null => {
      const stage = contentRef.current;
      if (!stage || commitAnchor.current) return null;
      clearTimeout(state.settleTimer);
      clearTimeout(state.hudTimer);
      const { scrollLeft, scrollTop } = scroll;
      const origin = viewportOrigin();
      const stageRect = stage.getBoundingClientRect();
      const transform = getComputedStyle(stage).transform;
      // Rebase on the interpolated transform if another input interrupts an animation.
      const matrix = transform === "none" ? null : new DOMMatrixReadOnly(transform);
      const factor = matrix?.a ?? 1;
      const stageOrigin = {
        x: stageRect.left - origin.x + scrollLeft - (matrix?.e ?? 0),
        y: stageRect.top - origin.y + scrollTop - (matrix?.f ?? 0),
      };
      const page = pageAt(stage, targetFocal.x + origin.x, targetFocal.y + origin.y);
      const pageRect = page?.getBoundingClientRect() ?? stageRect;
      const prevScale = latest.current.scale;
      gesture.current = {
        input,
        prevScale,
        nextScale: prevScale * factor,
        focal: {
          x: stageOrigin.x - scrollLeft + (targetFocal.x + origin.x - stageRect.left) / factor,
          y: stageOrigin.y - scrollTop + (targetFocal.y + origin.y - stageRect.top) / factor,
        },
        targetFocal,
        scrollLeft,
        scrollTop,
        contentOffset: {
          x: stageOrigin.x + (pageRect.left - stageRect.left) / factor,
          y: stageOrigin.y + (pageRect.top - stageRect.top) / factor,
        },
        stageOrigin,
        page: page ? Number(page.dataset.page) : null,
        zoom: latest.current.zoom,
        lastInput: performance.now(),
      };
      focalPage.current = gesture.current.page;
      setPreviewing(true);
      return gesture.current;
    };

    const paintPreview = (active: Gesture, animate: boolean) => {
      state.previewFrame = 0;
      const stage = contentRef.current;
      if (!stage || gesture.current !== active) return;
      const factor = active.nextScale / active.prevScale;
      const { scrollLeft, scrollTop } = anchorScroll({ ...active, contentOffset: active.stageOrigin });
      const x = scroll.scrollLeft - scrollLeft;
      const y = scroll.scrollTop - scrollTop;
      const height = scroll.clientHeight;
      stage.style.transformOrigin = "0 0";
      stage.style.transition = animate ? `transform ${ANIMATION_DURATION}ms ease-out` : "";
      stage.style.transform = `translate(${x}px, ${y}px) scale(${factor})`;
      // Virtual rows newly revealed by zoom-out or pinch pan must exist during the preview too.
      const top = Math.floor((scrollTop - active.stageOrigin.y) / factor);
      const bottom = Math.ceil((scrollTop - active.stageOrigin.y + height) / factor);
      setPreviewRange((range) => (range?.top === top && range.bottom === bottom ? range : { top, bottom }));
      setHud(Math.round((active.nextScale / CSS_PIXELS_PER_POINT) * 100));
    };

    const showPreview = (active: Gesture, zoom: ZoomMode, targetFocal = active.targetFocal, animate = false) => {
      // Accumulate every wheel delta, but write the transform and update React only once per frame.
      active.zoom = zoom;
      active.nextScale = latest.current.scaleForZoom(zoom);
      active.targetFocal = targetFocal;
      active.lastInput = performance.now();
      cancelAnimationFrame(state.previewFrame);
      state.previewFrame = requestAnimationFrame(() => paintPreview(active, animate));
    };

    const commit = () => {
      const active = gesture.current;
      if (!active) return;
      cancelAnimationFrame(state.previewFrame);
      state.previewFrame = 0;
      gesture.current = null;
      commitAnchor.current = active;
      setPreviewing(false);
      setPreviewRange(null);
      setHud(Math.round((active.nextScale / CSS_PIXELS_PER_POINT) * 100));
      state.hudTimer = setTimeout(() => {
        focalPage.current = null;
        setHud(null);
      }, HUD_DURATION);
      if (active.zoom !== latest.current.zoom) latest.current.onCommit(active.zoom);
    };

    // Wheel events have no release event. A quiet period is the end of the wheel burst.
    const settleGesture = () => {
      clearTimeout(state.settleTimer);
      const active = gesture.current;
      if (active) state.settleTimer = setTimeout(commit, Math.max(0, GESTURE_IDLE - (performance.now() - active.lastInput)));
    };

    const floor = () => latest.current.scaleForZoom("fit-page") / CSS_PIXELS_PER_POINT;
    const manualZoom = (value: number) => clampZoom(value, floor());
    const discrete = (mode: ZoomMode, focal = centre()) => {
      const previous = gesture.current;
      const zoom = typeof mode === "number" ? manualZoom(mode) : mode;
      if (!previous && zoom === latest.current.zoom) return;
      const active = previous?.input === "discrete" && distance(previous.targetFocal, focal) < 0.1 ? previous : begin("discrete", focal);
      if (!active) return;
      clearTimeout(state.settleTimer);
      if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
        active.zoom = zoom;
        active.nextScale = latest.current.scaleForZoom(zoom);
        commit();
      } else {
        showPreview(active, zoom, focal, true);
        state.settleTimer = setTimeout(commit, ANIMATION_DURATION + 50);
      }
    };
    const toggle = (point: Point) => {
      const zoom = gesture.current?.zoom ?? latest.current.zoom;
      discrete(zoom === "fit-width" ? 2 : "fit-width", viewportPoint(point));
    };

    actions.current = {
      requestZoom: discrete,
      zoomBy: (dir) => {
        const currentScale = gesture.current?.nextScale ?? latest.current.scale;
        discrete(dir === 0 ? "fit-width" : nextStep(currentScale / CSS_PIXELS_PER_POINT, dir, floor()));
      },
    };

    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      const previous = gesture.current;
      if (previous?.input === "touch" || previous?.input === "webkit") return;
      const focal = viewportPoint({ x: event.clientX, y: event.clientY });
      // Follow small pointer movements without recapturing the content anchor on every event.
      const continuing =
        previous?.input === "wheel" &&
        performance.now() - previous.lastInput <= GESTURE_IDLE &&
        distance(previous.targetFocal, focal) <= WHEEL_REBASE_DISTANCE;
      const active = continuing ? previous : begin("wheel", focal);
      if (!active) return;
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? scroll.clientHeight : 1;
      const zoom = manualZoom((active.nextScale / CSS_PIXELS_PER_POINT) * Math.exp(-event.deltaY * unit * 0.002));
      showPreview(active, zoom, focal);
      settleGesture();
    };

    const onTouchStart = (event: TouchEvent) => {
      if (event.touches.length === 2) {
        event.preventDefault();
        state.suppressTap = true;
        state.tapStart = state.lastTap = null;
        const geometry = touchGeometry(event.touches);
        const active = begin("touch", viewportPoint(geometry.point));
        if (!active) return;
        state.pinchDistance = Math.max(geometry.distance, 1);
        state.pinchScale = active.nextScale;
      } else if (event.touches.length === 1 && !state.suppressTap) {
        const page = zoomTapPage(event);
        state.tapStart = page && !hasSelection() ? { point: touchPoint(event.touches[0]), time: performance.now(), page } : null;
      }
    };

    const onTouchMove = (event: TouchEvent) => {
      const start = state.tapStart;
      if (start && (event.touches.length !== 1 || distance(start.point, touchPoint(event.touches[0])) > TAP_SLOP)) {
        state.tapStart = state.lastTap = null;
      }
      const active = gesture.current;
      if (!state.suppressTap) return;
      event.preventDefault();
      if (active?.input !== "touch" || event.touches.length !== 2) return;
      const geometry = touchGeometry(event.touches);
      showPreview(
        active,
        manualZoom(((state.pinchScale / CSS_PIXELS_PER_POINT) * geometry.distance) / state.pinchDistance),
        viewportPoint(geometry.point),
      );
    };

    const onTouchEnd = (event: TouchEvent) => {
      if (state.suppressTap) {
        event.preventDefault();
        if (event.touches.length < 2 && gesture.current?.input === "touch") settleGesture();
        if (!event.touches.length) state.suppressTap = false;
        return;
      }
      const start = state.tapStart;
      state.tapStart = null;
      const now = performance.now();
      if (!start || event.type === "touchcancel" || !event.changedTouches.length || now - start.time >= TAP_INTERVAL || hasSelection()) {
        state.lastTap = null;
        return;
      }
      const point = touchPoint(event.changedTouches[0]);
      if (distance(start.point, point) > TAP_SLOP) {
        state.lastTap = null;
        return;
      }
      const last = state.lastTap;
      if (last?.page === start.page && now - last.time <= PDF_DOUBLE_TAP_MS && distance(last.point, point) <= TAP_SLOP * 2) {
        event.preventDefault();
        state.touchZoomTime = now;
        state.lastTap = null;
        toggle(point);
      } else state.lastTap = { point, time: now, page: start.page };
    };

    const onGestureStart = (event: WebKitGesture) => {
      event.preventDefault();
      if (state.suppressTap) return;
      const reported =
        event.clientX !== undefined && event.clientY !== undefined ? viewportPoint({ x: event.clientX, y: event.clientY }) : null;
      const inside =
        reported && reported.x >= 0 && reported.x <= scroll.clientWidth && reported.y >= 0 && reported.y <= scroll.clientHeight;
      const focal = inside ? reported : state.pointer ? viewportPoint(state.pointer) : centre();
      const active = begin("webkit", focal);
      if (active) state.webKitScale = active.nextScale;
    };
    const onGestureChange = (event: WebKitGesture) => {
      event.preventDefault();
      const active = gesture.current;
      if (active?.input === "webkit") showPreview(active, manualZoom((state.webKitScale / CSS_PIXELS_PER_POINT) * (event.scale ?? 1)));
    };
    const onGestureEnd = (event: WebKitGesture) => {
      event.preventDefault();
      if (gesture.current?.input === "webkit") settleGesture();
    };

    const onPointerMove = (event: PointerEvent) => {
      state.pointer = { x: event.clientX, y: event.clientY };
    };
    const onMouseDown = (event: MouseEvent) => {
      state.selectedAtMouseDown = (event.detail > 1 && state.selectedAtMouseDown) || hasSelection();
    };
    const onDoubleClick = (event: MouseEvent) => {
      const page = zoomTapPage(event);
      if (!page || performance.now() - state.touchZoomTime <= TAP_INTERVAL || state.selectedAtMouseDown || hasSelection()) return;
      event.preventDefault();
      toggle({ x: event.clientX, y: event.clientY });
    };
    const onTransitionEnd = (event: TransitionEvent) => {
      const active = gesture.current;
      if (event.target !== contentRef.current || event.propertyName !== "transform" || active?.input !== "discrete") return;
      if (performance.now() - active.lastInput < ANIMATION_DURATION - 16) return;
      clearTimeout(state.settleTimer);
      commit();
    };

    scroll.addEventListener("wheel", onWheel, { passive: false });
    scroll.addEventListener("touchstart", onTouchStart, { passive: false });
    scroll.addEventListener("touchmove", onTouchMove, { passive: false });
    scroll.addEventListener("touchend", onTouchEnd, { passive: false });
    scroll.addEventListener("touchcancel", onTouchEnd, { passive: false });
    scroll.addEventListener("gesturestart", onGestureStart, { passive: false });
    scroll.addEventListener("gesturechange", onGestureChange, { passive: false });
    scroll.addEventListener("gestureend", onGestureEnd, { passive: false });
    scroll.addEventListener("pointermove", onPointerMove, { passive: true });
    scroll.addEventListener("mousedown", onMouseDown, { passive: true });
    scroll.addEventListener("dblclick", onDoubleClick);
    scroll.addEventListener("transitionend", onTransitionEnd);
    return () => {
      cancelAnimationFrame(state.previewFrame);
      clearTimeout(state.settleTimer);
      clearTimeout(state.hudTimer);
      Object.assign(state, initialInput);
      clearPreview(content);
      if (contentRef.current && contentRef.current !== content) clearPreview(contentRef.current);
      gesture.current = null;
      commitAnchor.current = null;
      focalPage.current = null;
      actions.current = null;
      scroll.removeEventListener("wheel", onWheel);
      scroll.removeEventListener("touchstart", onTouchStart);
      scroll.removeEventListener("touchmove", onTouchMove);
      scroll.removeEventListener("touchend", onTouchEnd);
      scroll.removeEventListener("touchcancel", onTouchEnd);
      scroll.removeEventListener("gesturestart", onGestureStart);
      scroll.removeEventListener("gesturechange", onGestureChange);
      scroll.removeEventListener("gestureend", onGestureEnd);
      scroll.removeEventListener("pointermove", onPointerMove);
      scroll.removeEventListener("mousedown", onMouseDown);
      scroll.removeEventListener("dblclick", onDoubleClick);
      scroll.removeEventListener("transitionend", onTransitionEnd);
    };
  }, [contentRef, enabled, scrollRef]);

  return { zoomBy, requestZoom, cancelZoom, hud, previewing, previewRange, commitAnchor, finishCommit, focalPage };
}
