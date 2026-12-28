// @vitest-environment jsdom

import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PDF_DOUBLE_TAP_MS } from "./engines/pdf/gestureTiming";
import { usePdfZoom } from "./engines/pdf/usePdfZoom";
import { useReader } from "./store";
import { canPanHorizontally, useSwipePaging } from "./useSwipePaging";

function PdfSurface({ onCenterTap, onZoom }: { onCenterTap: () => void; onZoom: () => void }) {
  const surface = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  useSwipePaging(surface, { active: true, paginated: false, epub: false, pdf: true, onCenterTap });
  usePdfZoom({ enabled: true, scrollRef, contentRef, scale: 1, zoom: "fit-width", scaleForZoom: () => 2, onCommit: onZoom });
  return (
    <div ref={surface}>
      <div ref={scrollRef}>
        <div ref={contentRef} style={{ transform: "none" }}>
          <div data-page="1" />
        </div>
      </div>
    </div>
  );
}

describe("PDF touch gestures", () => {
  let container: HTMLDivElement;
  let root: Root;
  let page: HTMLElement;
  const onCenterTap = vi.fn();
  const onZoom = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    onCenterTap.mockClear();
    onZoom.mockClear();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    act(() => root.render(<PdfSurface onCenterTap={onCenterTap} onZoom={onZoom} />));
    page = container.querySelector<HTMLElement>("[data-page]")!;
    vi.spyOn(container.firstElementChild!, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 800));
    Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => page });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    Reflect.deleteProperty(document, "elementFromPoint");
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  function tap() {
    const point = { clientX: 200, clientY: 400 };
    const touch = { ...point, identifier: 1 } as Touch;
    const options = { bubbles: true, cancelable: true, changedTouches: [touch] };
    page.dispatchEvent(new TouchEvent("touchstart", { ...options, touches: [touch] }));
    page.dispatchEvent(new TouchEvent("touchend", options));
    page.dispatchEvent(new MouseEvent("click", { ...point, bubbles: true }));
  }

  it("toggles reader chrome after one tap and the double-tap window", () => {
    act(tap);
    vi.advanceTimersByTime(PDF_DOUBLE_TAP_MS - 1);
    expect(onCenterTap).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onCenterTap).toHaveBeenCalledTimes(1);
    expect(onZoom).not.toHaveBeenCalled();
  });

  it("zooms on a double tap without toggling reader chrome", () => {
    act(tap);
    vi.advanceTimersByTime(PDF_DOUBLE_TAP_MS - 1);
    act(tap);
    vi.advanceTimersByTime(PDF_DOUBLE_TAP_MS);
    expect(onZoom).toHaveBeenCalledTimes(1);
    expect(onCenterTap).not.toHaveBeenCalled();
  });

  it("keeps a single tap when the following touch is cancelled", () => {
    act(tap);
    vi.advanceTimersByTime(150);
    const touch = { clientX: 200, clientY: 400, identifier: 1 } as Touch;
    page.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, touches: [touch] }));
    page.dispatchEvent(new TouchEvent("touchcancel", { bubbles: true, changedTouches: [touch] }));
    vi.advanceTimersByTime(PDF_DOUBLE_TAP_MS - 150);
    expect(onCenterTap).toHaveBeenCalledTimes(1);
    expect(onZoom).not.toHaveBeenCalled();
  });
});

function sized(el: Element, scrollWidth: number, clientWidth: number) {
  Object.defineProperty(el, "scrollWidth", { configurable: true, value: scrollWidth });
  Object.defineProperty(el, "clientWidth", { configurable: true, value: clientWidth });
}

describe("canPanHorizontally", () => {
  it("ignores an EPUB chapter body whose overflow belongs to the viewport", () => {
    const iframe = document.createElement("iframe");
    document.body.append(iframe);
    const frame = iframe.contentDocument!;
    frame.body.innerHTML = "<p>Alice was beginning to get very tired</p>";
    // epub.js sets overflow-y: hidden on the body, so a browser computes overflow-x as auto.
    frame.body.style.overflowY = "hidden";
    frame.body.style.overflowX = "auto";
    sized(frame.body, 1418, 358);
    sized(frame.documentElement, 1432, 1432);
    const host = document.createElement("div");
    expect(canPanHorizontally(frame.querySelector("p")!, host)).toBe(false);
    iframe.remove();
  });

  it("still sees a wide table that scrolls sideways", () => {
    const host = document.createElement("div");
    host.innerHTML = '<div style="overflow-x: auto"><table><tr><td>cell</td></tr></table></div>';
    document.body.append(host);
    const scroller = host.firstElementChild!;
    sized(scroller, 900, 300);
    expect(canPanHorizontally(host.querySelector("td")!, host)).toBe(true);
    host.remove();
  });
});

function EpubSurface({ dir }: { dir: "ltr" | "rtl" }) {
  const surface = useRef<HTMLDivElement>(null);
  useSwipePaging(surface, { active: true, paginated: true, epub: true, pdf: false, onCenterTap: () => undefined });
  return (
    <div ref={surface}>
      <div className="epub-container" dir={dir}>
        <p>text</p>
      </div>
    </div>
  );
}

function PagedPdfSurface({ rtl }: { rtl: boolean }) {
  const surface = useRef<HTMLDivElement>(null);
  useSwipePaging(surface, { active: true, paginated: true, epub: false, pdf: true, rtl: () => rtl, onCenterTap: () => undefined });
  return (
    <div ref={surface}>
      <div>
        <p>page</p>
      </div>
    </div>
  );
}

describe("swipes and edge taps follow the reading direction", () => {
  let container: HTMLDivElement;
  let root: Root;
  const next = vi.fn();
  const prev = vi.fn();

  function mount(dir: "ltr" | "rtl") {
    act(() => root.render(<EpubSurface dir={dir} />));
    vi.spyOn(container.firstElementChild!, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 800));
    return container.querySelector("p")!;
  }

  function touch(target: Element, from: number, to: number) {
    const start = { clientX: from, clientY: 400, screenX: from, screenY: 400, identifier: 1 } as Touch;
    const end = { ...start, clientX: to, screenX: to } as Touch;
    target.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, cancelable: true, touches: [start], changedTouches: [start] }));
    target.dispatchEvent(new TouchEvent("touchend", { bubbles: true, cancelable: true, changedTouches: [end] }));
  }

  function tapAt(target: Element, x: number) {
    touch(target, x, x);
    target.dispatchEvent(new MouseEvent("click", { clientX: x, clientY: 400, bubbles: true }));
    act(() => vi.runOnlyPendingTimers());
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    next.mockClear();
    prev.mockClear();
    useReader.setState({ engine: { next, prev } as unknown as ReturnType<typeof useReader.getState>["engine"] });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    useReader.setState({ engine: null });
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("turns forward on a left swipe and the right edge in a left-to-right book", () => {
    const text = mount("ltr");
    touch(text, 300, 100);
    tapAt(text, 390);
    expect(next).toHaveBeenCalledTimes(2);
    expect(prev).not.toHaveBeenCalled();
  });

  it("turns forward on a right swipe and the left edge in a right-to-left book", () => {
    const text = mount("rtl");
    touch(text, 100, 300);
    tapAt(text, 10);
    expect(next).toHaveBeenCalledTimes(2);
    touch(text, 300, 100);
    tapAt(text, 390);
    expect(prev).toHaveBeenCalledTimes(2);
  });

  it("turns forward on a right swipe in a right-to-left PDF spread", () => {
    act(() => root.render(<PagedPdfSurface rtl />));
    const page = container.querySelector("p")!;
    touch(page, 100, 300);
    expect(next).toHaveBeenCalledTimes(1);
    touch(page, 300, 100);
    expect(prev).toHaveBeenCalledTimes(1);
  });

  it("keeps the usual direction for a left-to-right PDF", () => {
    act(() => root.render(<PagedPdfSurface rtl={false} />));
    const page = container.querySelector("p")!;
    touch(page, 300, 100);
    expect(next).toHaveBeenCalledTimes(1);
    expect(prev).not.toHaveBeenCalled();
  });
});

function SlideSurface() {
  const surface = useRef<HTMLDivElement>(null);
  useSwipePaging(surface, { active: true, paginated: true, epub: true, pdf: false, slide: true, onCenterTap: () => undefined });
  return (
    <div ref={surface}>
      <div className="epub-container" dir="ltr">
        <p>text</p>
      </div>
    </div>
  );
}

describe("the Slide page turn", () => {
  let container: HTMLDivElement;
  let root: Root;
  const next = vi.fn();
  const slideWith = (busy: boolean) => ({
    start: vi.fn(() => !busy),
    move: vi.fn(),
    end: vi.fn(),
    busy: () => busy,
    turn: vi.fn(() => true),
  });
  const useEngine = (swipe: ReturnType<typeof slideWith>) =>
    useReader.setState({ engine: { next, prev: vi.fn(), swipe } as unknown as ReturnType<typeof useReader.getState>["engine"] });
  const point = (x: number) => ({ clientX: x, clientY: 400, screenX: x, screenY: 400, identifier: 1 }) as Touch;
  const fire = (target: Element, type: string, touch: Touch, active = true) =>
    target.dispatchEvent(
      new TouchEvent(type, { bubbles: true, cancelable: true, touches: active ? [touch] : [], changedTouches: [touch] }),
    );

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    next.mockClear();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    act(() => root.render(<SlideSurface />));
    vi.spyOn(container.firstElementChild!, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 800));
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    useReader.setState({ engine: null });
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("hands a tap during an animation to the slide instead of turning underneath it", () => {
    const swipe = slideWith(true);
    useEngine(swipe);
    const text = container.querySelector("p")!;
    fire(text, "touchstart", point(390));
    fire(text, "touchend", point(390), false);
    text.dispatchEvent(new MouseEvent("click", { clientX: 390, clientY: 400, bubbles: true }));
    act(() => vi.runOnlyPendingTimers());
    expect(swipe.turn).toHaveBeenCalledTimes(1);
    expect(swipe.turn).toHaveBeenCalledWith(1);
    expect(next).not.toHaveBeenCalled();
  });

  it("keeps the first edge tap when a swipe starts before timers run", () => {
    const swipe = slideWith(false);
    swipe.busy = () => swipe.turn.mock.calls.length > 0;
    swipe.start.mockImplementation(() => !swipe.busy());
    useEngine(swipe);
    const text = container.querySelector("p")!;
    fire(text, "touchstart", point(40));
    fire(text, "touchend", point(40), false);
    text.dispatchEvent(new MouseEvent("click", { clientX: 40, clientY: 400, bubbles: true }));
    fire(text, "touchstart", point(105));
    fire(text, "touchmove", point(265));
    fire(text, "touchend", point(265), false);
    act(() => vi.runOnlyPendingTimers());
    expect(swipe.turn.mock.calls).toEqual([[-1], [-1]]);
  });

  it("keeps a stationary edge tap when a sliding chapter moves under the finger and no click follows", () => {
    const swipe = slideWith(true);
    useEngine(swipe);
    const text = container.querySelector("p")!;
    fire(text, "touchstart", point(360));
    fire(text, "touchend", { ...point(360), clientX: 637 } as Touch, false);
    expect(swipe.turn.mock.calls).toEqual([[1]]);
  });

  it("uses the finger direction even if the chapter travels further than a quick swipe", () => {
    const swipe = slideWith(true);
    useEngine(swipe);
    const text = container.querySelector("p")!;
    fire(text, "touchstart", point(270));
    fire(text, "touchmove", { ...point(160), clientX: 320 } as Touch);
    fire(text, "touchend", { ...point(100), clientX: 377 } as Touch, false);
    expect(swipe.turn.mock.calls).toEqual([[1]]);
  });

  it("finishes a drag on the slide it started with when the engine is replaced", () => {
    const first = slideWith(false);
    useEngine(first);
    const text = container.querySelector("p")!;
    fire(text, "touchstart", point(300));
    fire(text, "touchmove", point(200));
    expect(first.start).toHaveBeenCalled();
    const second = slideWith(false);
    useEngine(second);
    fire(text, "touchmove", point(150));
    fire(text, "touchend", point(100), false);
    expect(first.move).toHaveBeenLastCalledWith(-150);
    expect(first.end).toHaveBeenCalledWith(1);
    expect(second.move).not.toHaveBeenCalled();
    expect(second.end).not.toHaveBeenCalled();
  });
});
