import { describe, expect, it } from "vitest";
import { anchorScroll, clampZoom, detailRegion, nextStep, trimScrollPadding } from "./zoomMath";

describe("anchorScroll", () => {
  it.each([0.5, 3])("keeps both focal coordinates fixed at scale %s", (nextScale) => {
    const prevScale = 1.25;
    const focal = { x: 215, y: 132 };
    const scrollLeft = 177;
    const scrollTop = 803;
    const contentOffset = { x: 108, y: 421 };
    const next = anchorScroll({ prevScale, nextScale, focal, scrollLeft, scrollTop, contentOffset });

    expect((next.scrollLeft + focal.x - contentOffset.x) / nextScale).toBeCloseTo((scrollLeft + focal.x - contentOffset.x) / prevScale);
    expect((next.scrollTop + focal.y - contentOffset.y) / nextScale).toBeCloseTo((scrollTop + focal.y - contentOffset.y) / prevScale);
  });

  it("follows a moving pinch midpoint even when the page origin moves", () => {
    const next = anchorScroll({
      prevScale: 1,
      nextScale: 2,
      focal: { x: 200, y: 300 },
      targetFocal: { x: 260, y: 250 },
      scrollLeft: 50,
      scrollTop: 600,
      contentOffset: { x: 120, y: 550 },
      nextContentOffset: { x: 24, y: 1050 },
    });

    expect(next).toEqual({ scrollLeft: 24, scrollTop: 1500 });
  });
});

describe("zoom limits and steps", () => {
  it("clamps to the supported zoom range", () => {
    expect(clampZoom(0.12, 0.41)).toBe(0.41);
    expect(nextStep(0.5, -1, 0.41)).toBe(0.41);
    expect(nextStep(0.1, -1, 0.04)).toBe(0.04);
    expect(clampZoom(0.01)).toBe(0.1);
    expect(clampZoom(1.33)).toBe(1.33);
    expect(clampZoom(30)).toBe(16);
  });

  it("includes steps past 400% and stops at both limits", () => {
    let zoom = 4;
    for (const step of [5, 6, 8, 10, 12, 16, 16]) {
      zoom = nextStep(zoom, 1);
      expect(zoom).toBe(step);
    }
    expect(nextStep(16, -1)).toBe(12);
    expect(nextStep(7.5, -1)).toBe(6);
    expect(nextStep(7.5, 1)).toBe(8);
    expect(nextStep(0.125, -1)).toBe(0.1);
    expect(nextStep(0.1, -1)).toBe(0.1);
  });
});

describe("trimScrollPadding", () => {
  const padding = { start: 80, end: 60, contentSize: 800, viewportSize: 400 };

  it("removes both hidden edges without changing the content offset", () => {
    const scrollOffset = 220;
    const next = trimScrollPadding({ ...padding, scrollOffset });
    expect(next).toEqual({ start: 0, end: 0, scrollOffset: 140 });
    expect(next.scrollOffset - next.start).toBe(scrollOffset - padding.start);
  });

  it("keeps the visible portion of the leading padding", () => {
    expect(trimScrollPadding({ ...padding, scrollOffset: 30.5 })).toEqual({ start: 50, end: 0, scrollOffset: 0.5 });
  });

  it("keeps only enough trailing padding to preserve the current scroll offset", () => {
    const next = trimScrollPadding({ ...padding, scrollOffset: 510.5 });
    expect(next).toEqual({ start: 0, end: 31, scrollOffset: 430.5 });
    expect(next.scrollOffset + padding.viewportSize).toBeLessThanOrEqual(padding.contentSize + next.end);
  });
});

describe("detailRegion", () => {
  const viewport = { x: 100, y: 50, width: 800, height: 500 };

  it("includes a margin and clips to the part of the page outside the viewport", () => {
    const page = { x: -320, y: 220, width: 960, height: 1200 };
    expect(detailRegion(page, viewport, 64)).toEqual({ x: 356, y: 0, width: 604, height: 394 });
  });

  it("leaves pages outside the viewport to the base render", () => {
    const page = { x: 0, y: 560, width: 800, height: 600 };
    expect(detailRegion(page, viewport, 64)).toBeNull();
  });
});
