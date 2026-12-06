// @vitest-environment jsdom

import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PDF_DOUBLE_TAP_MS } from "./engines/pdf/gestureTiming";
import { usePdfZoom } from "./engines/pdf/usePdfZoom";
import { useSwipePaging } from "./useSwipePaging";

function PdfSurface({ onCenterTap, onZoom }: { onCenterTap: () => void; onZoom: () => void }) {
  const surface = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  useSwipePaging(surface, { active: true, paginated: false, epub: false, pdf: true, onCenterTap });
  usePdfZoom({ enabled: true, scrollRef, contentRef, scale: 1, zoom: "fit-width", scaleForZoom: () => 2, onCommit: onZoom });
  return (
    <div ref={surface}>
      <div ref={scrollRef}>
        <div ref={contentRef} style={{ transform: "none" }}><div data-page="1" /></div>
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
