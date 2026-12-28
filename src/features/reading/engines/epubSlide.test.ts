// @vitest-environment jsdom

import type { Rendition } from "epubjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPageSlide } from "./epubSlide";

const DELTA = 400;

/** A paged chapter three pages wide, with animations the test finishes by hand. */
function setup() {
  const parent = document.createElement("div");
  const container = document.createElement("div");
  const view = document.createElement("div");
  container.append(view);
  parent.append(container);
  document.body.append(parent);
  let left = 0;
  Object.defineProperty(container, "scrollLeft", { configurable: true, get: () => left });
  Object.defineProperty(container, "scrollWidth", { configurable: true, value: DELTA * 3 });
  Object.defineProperty(container, "clientWidth", { configurable: true, value: DELTA });
  const manager = {
    views: { all: () => [{ element: view }] },
    layout: { delta: DELTA },
    container,
    settings: {},
    scrollTo: vi.fn((x: number) => {
      left = x;
    }),
  };
  const rendition = {
    manager,
    settings: { flow: "paginated" },
    location: { atStart: false, atEnd: false },
    reportLocation: vi.fn(() => Promise.resolve()),
    next: vi.fn(() => Promise.resolve()),
    prev: vi.fn(() => Promise.resolve()),
  };
  const slide = createPageSlide(
    () => rendition as unknown as Rendition,
    () => undefined,
  );
  return { parent, manager, rendition, slide };
}

const running: (() => void)[] = [];
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
async function finishAnimations() {
  while (running.length) running.shift()!();
  await settle();
}

describe("createPageSlide", () => {
  beforeEach(() => {
    running.length = 0;
    Element.prototype.animate = vi.fn(() => {
      let done = () => undefined as void;
      const finished = new Promise<void>((resolve) => (done = resolve));
      running.push(done);
      return { finished, cancel: () => undefined } as unknown as Animation;
    });
  });

  afterEach(() => {
    document.body.innerHTML = "";
    Reflect.deleteProperty(Element.prototype, "animate");
  });

  it("holds a turn requested during an animation and plays it afterwards", async () => {
    const { manager, rendition, slide } = setup();
    expect(slide.turn(1)).toBe(true);
    expect(slide.busy()).toBe(true);
    expect(slide.turn(1)).toBe(true);
    await finishAnimations();
    expect(manager.scrollTo).toHaveBeenNthCalledWith(1, DELTA, 0, true);
    await finishAnimations();
    expect(manager.scrollTo).toHaveBeenNthCalledWith(2, DELTA * 2, 0, true);
    expect(rendition.next).not.toHaveBeenCalled();
    expect(slide.busy()).toBe(false);
    expect(document.querySelector("[data-page-shadow]")).toBeNull();
  });

  it("moves the edge shadow with the page, on the same timing", () => {
    const { slide } = setup();
    slide.turn(1);
    const [page, shadow] = vi.mocked(Element.prototype.animate).mock.calls;
    expect(shadow[1]).toEqual(page[1]);
    expect(shadow[0]).toEqual([
      { offset: 0, transform: "translate3d(400px, 0, 0)", opacity: 0 },
      { offset: 0.07, transform: "translate3d(372px, 0, 0)", opacity: 1 },
      { offset: 0.93, transform: "translate3d(28px, 0, 0)", opacity: 1 },
      { offset: 1, transform: "translate3d(0px, 0, 0)", opacity: 0 },
    ]);
  });

  it("refuses layouts it can't slide, so the caller turns normally", () => {
    const { manager, slide } = setup();
    manager.settings = { direction: "rtl" };
    expect(slide.turn(1)).toBe(false);
    expect(slide.busy()).toBe(false);
  });
});
