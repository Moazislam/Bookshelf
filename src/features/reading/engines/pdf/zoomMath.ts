export type ZoomMode = "fit-width" | "fit-page" | number;

export type Point = { x: number; y: number };
export type Bounds = Point & { width: number; height: number };

export const CSS_PIXELS_PER_POINT = 96 / 72;
const MIN_ZOOM = 0.1;
const MAX_ZOOM = 16;
const ZOOM_STEPS = [
  0.1, 0.125, 0.167, 0.2, 0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5, 6, 8, 10, 12, 16,
];

export function clampZoom(zoom: number, floor = MIN_ZOOM): number {
  return Number.isNaN(zoom) ? 1 : Math.min(MAX_ZOOM, Math.max(floor, zoom));
}

export function nextStep(current: number, dir: 1 | -1, floor = MIN_ZOOM): number {
  const zoom = clampZoom(current, floor);
  const epsilon = 1e-6;
  if (dir > 0) return ZOOM_STEPS.find((step) => step > zoom + epsilon) ?? MAX_ZOOM;
  const index = ZOOM_STEPS.findIndex((step) => step >= zoom - epsilon);
  return Math.max(floor, ZOOM_STEPS[index - 1] ?? floor);
}

export interface ZoomAnchor {
  prevScale: number;
  nextScale: number;
  focal: Point;
  scrollLeft: number;
  scrollTop: number;
  contentOffset: Point;
  nextContentOffset?: Point;
  targetFocal?: Point;
}

/** Convert the viewport point to page coordinates, then back to a scroll offset at the new scale. */
export function anchorScroll({
  prevScale,
  nextScale,
  focal,
  scrollLeft,
  scrollTop,
  contentOffset,
  nextContentOffset = contentOffset,
  targetFocal = focal,
}: ZoomAnchor) {
  const factor = nextScale / prevScale;
  return {
    scrollLeft: nextContentOffset.x + (scrollLeft + focal.x - contentOffset.x) * factor - targetFocal.x,
    scrollTop: nextContentOffset.y + (scrollTop + focal.y - contentOffset.y) * factor - targetFocal.y,
  };
}

interface ScrollPadding {
  scrollOffset: number;
  viewportSize: number;
  contentSize: number;
  start: number;
  end: number;
}

/** Keep only the temporary padding that intersects the viewport on this axis. */
export function trimScrollPadding({ scrollOffset, viewportSize, contentSize, start, end }: ScrollPadding) {
  const nextStart = Math.max(0, start - Math.floor(Math.max(0, scrollOffset)));
  const nextEnd = Math.min(end, Math.max(0, Math.ceil(scrollOffset + viewportSize - start - contentSize)));
  return { start: nextStart, end: nextEnd, scrollOffset: scrollOffset - (start - nextStart) };
}

/** Select the visible area plus a margin, expressed relative to the page's top left. */
export function detailRegion(page: Bounds, viewport: Bounds, margin: number): Bounds | null {
  const left = Math.max(page.x, viewport.x);
  const top = Math.max(page.y, viewport.y);
  const right = Math.min(page.x + page.width, viewport.x + viewport.width);
  const bottom = Math.min(page.y + page.height, viewport.y + viewport.height);
  if (left >= right || top >= bottom) return null;

  const x = Math.max(0, left - page.x - margin);
  const y = Math.max(0, top - page.y - margin);
  return {
    x,
    y,
    width: Math.min(page.width, right - page.x + margin) - x,
    height: Math.min(page.height, bottom - page.y + margin) - y,
  };
}
