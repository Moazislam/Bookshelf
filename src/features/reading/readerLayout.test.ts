import { describe, expect, it } from "vitest";
import { fitPanelWidths, maxPanelWidth, PANEL_MAX, PANEL_MIN, placeFloatingPanel, READER_MIN } from "./readerLayout";

describe("reader side panel widths", () => {
  it("keeps requested widths that fit", () => {
    expect(fitPanelWidths(1400, 280, 340)).toEqual({ left: 280, right: 340 });
    expect(fitPanelWidths(1400, 280, 0)).toEqual({ left: 280, right: 0 });
  });

  it("clamps stored widths to the panel range", () => {
    expect(fitPanelWidths(3000, 900, 100)).toEqual({ left: PANEL_MAX, right: PANEL_MIN });
  });

  it("shrinks two wide panels together and keeps the book's minimum width", () => {
    const { left, right } = fitPanelWidths(1024, 560, 560);
    expect(left + right).toBeLessThanOrEqual(1024 - READER_MIN);
    expect(left).toBe(right);
    expect(left).toBeGreaterThanOrEqual(PANEL_MIN);
  });

  it("shrinks in proportion to each panel's width above the minimum", () => {
    const { left, right } = fitPanelWidths(900, 320, 520);
    expect(left + right).toBeLessThanOrEqual(900 - READER_MIN);
    expect(right - PANEL_MIN).toBeCloseTo(3 * (left - PANEL_MIN), -1);
  });

  it("never goes below the panel minimum, even when the book cannot get its minimum", () => {
    expect(fitPanelWidths(600, 400, 400)).toEqual({ left: PANEL_MIN, right: PANEL_MIN });
  });

  it("fits two default panels at the tablet breakpoint", () => {
    const { left, right } = fitPanelWidths(768, 280, 340);
    expect(768 - left - right).toBeGreaterThanOrEqual(READER_MIN);
  });

  it("limits a dragged panel to the room the other panel leaves", () => {
    expect(maxPanelWidth(1024, 340)).toBe(1024 - READER_MIN - 340);
    expect(maxPanelWidth(3000, 0)).toBe(PANEL_MAX);
    expect(maxPanelWidth(600, 300)).toBe(PANEL_MIN);
  });
});

describe("floating panel placement", () => {
  const viewport = { width: 400, height: 800 };
  const none = { top: 0, right: 0, bottom: 0, left: 0 };
  const size = { width: 212, height: 300 };

  it("opens above the anchor when there is room", () => {
    expect(placeFloatingPanel({ top: 500, bottom: 540, left: 100, width: 200 }, size, viewport, none)).toEqual({
      above: true,
      dx: 0,
      dy: 0,
    });
  });

  it("opens below when there is more room below", () => {
    expect(placeFloatingPanel({ top: 100, bottom: 140, left: 100, width: 200 }, size, viewport, none)).toMatchObject({
      above: false,
      dy: 0,
    });
  });

  it("keeps a bottom-docked anchor's panel inside a short landscape window and its safe areas", () => {
    const short = { width: 800, height: 360 };
    const insets = { top: 24, right: 40, bottom: 16, left: 40 };
    const anchor = { top: 280, bottom: 320, left: 600, width: 200 };
    const { dx, dy } = placeFloatingPanel(anchor, size, short, insets);
    const left = anchor.left + anchor.width / 2 - size.width / 2 + dx;
    const top = anchor.top - 8 - size.height + dy;
    expect(top).toBeGreaterThanOrEqual(insets.top + 8);
    expect(top + size.height).toBeLessThanOrEqual(short.height - insets.bottom - 8);
    expect(left + size.width).toBeLessThanOrEqual(short.width - insets.right - 8);
  });

  it("pins to the top inset when the panel is taller than the window", () => {
    const { dy, above } = placeFloatingPanel({ top: 150, bottom: 190, left: 100, width: 200 }, size, { width: 400, height: 280 }, none);
    expect(150 + (above ? -8 - size.height : 190 + 8 - 150) + dy).toBe(8);
  });
});
