import { describe, expect, it } from "vitest";
import { filterSteps, LIBRARY_STEPS, placeCard, READER_STEPS, stepBody, type TourContext } from "./steps";

const desktop: TourContext = { mobile: false, mod: "Ctrl" };

describe("filterSteps", () => {
  it("skips steps whose target is not on screen", () => {
    const present = new Set(["add", "search"]);
    const ids = filterSteps(LIBRARY_STEPS, desktop, (t) => t.some((id) => present.has(id))).map((s) => s.id);
    // "formats" has no target, so it always stays.
    expect(ids).toEqual(["add", "search", "formats"]);
  });

  it("uses the phone fallback target when the desktop control is hidden", () => {
    const ids = filterSteps(LIBRARY_STEPS, { ...desktop, mobile: true }, (t) => t.includes("more")).map((s) => s.id);
    expect(ids).toContain("settings");
  });

  it("shows the zoom step for PDFs only", () => {
    const all = () => true;
    expect(filterSteps(READER_STEPS, { ...desktop, format: "pdf" }, all).map((s) => s.id)).toContain("zoom");
    expect(filterSteps(READER_STEPS, { ...desktop, format: "epub" }, all).map((s) => s.id)).not.toContain("zoom");
  });

  it("adapts copy to the platform", () => {
    const zoom = READER_STEPS.find((s) => s.id === "zoom")!;
    expect(stepBody(zoom, { mobile: true, mod: "Ctrl" })).toMatch(/Pinch/);
    expect(stepBody(zoom, { mobile: false, mod: "⌘" })).toContain("⌘+0");
  });
});

describe("placeCard", () => {
  const card = { w: 300, h: 150 };
  const view = { w: 1000, h: 700 };

  it("prefers below the target", () => {
    const p = placeCard({ x: 400, y: 100, w: 100, h: 40 }, card, view);
    expect(p.side).toBe("bottom");
    expect(p.y).toBeGreaterThan(140);
  });

  it("flips above when there is no room below", () => {
    const p = placeCard({ x: 400, y: 620, w: 100, h: 50 }, card, view);
    expect(p.side).toBe("top");
    expect(p.y + card.h).toBeLessThanOrEqual(620);
  });

  it("flips to the right of a tall target in the left edge", () => {
    const p = placeCard({ x: 0, y: 0, w: 200, h: 700 }, card, view);
    expect(p.side).toBe("right");
    expect(p.x).toBeGreaterThanOrEqual(200);
  });

  it("keeps the card inside the viewport horizontally", () => {
    const p = placeCard({ x: 960, y: 100, w: 40, h: 40 }, card, view);
    expect(p.x + card.w).toBeLessThanOrEqual(view.w);
    expect(p.x).toBeGreaterThanOrEqual(0);
  });

  it("centres without a target", () => {
    expect(placeCard(null, card, view)).toEqual({ x: 350, y: 275, side: "center" });
  });

  it("falls back inside the viewport when the target fills the screen", () => {
    const p = placeCard({ x: 0, y: 0, w: 1000, h: 700 }, card, view);
    expect(p.side).toBe("center");
    expect(p.y + card.h).toBeLessThanOrEqual(view.h);
  });

  it("stays on screen on a 375px phone", () => {
    const phone = { w: 375, h: 667 };
    const p = placeCard({ x: 300, y: 600, w: 75, h: 60 }, { w: 320, h: 180 }, phone);
    expect(p.x).toBeGreaterThanOrEqual(0);
    expect(p.x + 320).toBeLessThanOrEqual(phone.w);
    expect(p.y).toBeGreaterThanOrEqual(0);
  });
});
