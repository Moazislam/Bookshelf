/** Desktop reader side panels: the user's widths, and the room the book always keeps. */
export const PANEL_MIN = 220;
export const PANEL_MAX = 560;
export const READER_MIN = 320;

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/**
 * Fit the open panels (width 0 = closed) into a row of `available` pixels so the book keeps
 * `READER_MIN`. When they do not fit, each panel gives up its width above `PANEL_MIN` in
 * proportion, so a restored or remembered pair shrinks together and grows back on resize.
 */
export function fitPanelWidths(available: number, left: number, right: number) {
  const want = [left, right].map((w) => (w > 0 ? clamp(w, PANEL_MIN, PANEL_MAX) : 0));
  const budget = Math.max(0, available - READER_MIN);
  const total = want[0] + want[1];
  if (total <= budget) return { left: want[0], right: want[1] };
  const floor = want.filter(Boolean).length * PANEL_MIN;
  const keep = total > floor ? Math.max(0, budget - floor) / (total - floor) : 0;
  const [l, r] = want.map((w) => (w ? Math.floor(PANEL_MIN + (w - PANEL_MIN) * keep) : 0));
  return { left: l, right: r };
}

/** The widest a dragged panel may become next to the other panel's current width. */
export function maxPanelWidth(available: number, other: number) {
  return clamp(available - READER_MIN - other, PANEL_MIN, PANEL_MAX);
}

type Box = { top: number; bottom: number; left: number; width: number };
type Insets = { top: number; right: number; bottom: number; left: number };

/**
 * Place a floating panel of `size` above its anchor when there is room (or more room than
 * below), otherwise below; then shift it so it stays inside the viewport minus safe areas.
 * Returns the shift from the natural centred position.
 */
export function placeFloatingPanel(
  anchor: Box,
  size: { width: number; height: number },
  viewport: { width: number; height: number },
  insets: Insets,
  gap = 8,
  margin = 8,
) {
  const minTop = insets.top + margin;
  const maxBottom = viewport.height - insets.bottom - margin;
  const spaceAbove = anchor.top - gap - minTop;
  const spaceBelow = maxBottom - anchor.bottom - gap;
  const above = spaceAbove >= size.height || spaceAbove >= spaceBelow;
  const left = anchor.left + anchor.width / 2 - size.width / 2;
  const top = above ? anchor.top - gap - size.height : anchor.bottom + gap;
  const minLeft = insets.left + margin;
  const maxLeft = viewport.width - insets.right - margin - size.width;
  return {
    above,
    dx: clamp(left, minLeft, Math.max(minLeft, maxLeft)) - left,
    dy: clamp(top, minTop, Math.max(minTop, maxBottom - size.height)) - top,
  };
}
