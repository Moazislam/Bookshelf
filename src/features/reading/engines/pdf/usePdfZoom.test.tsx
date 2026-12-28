// @vitest-environment jsdom
import { act, useLayoutEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { usePdfZoom } from "./usePdfZoom";
import { CSS_PIXELS_PER_POINT, type ZoomMode } from "./zoomMath";

it("coalesces wheel deltas into a CSS preview and commits once at the original page point", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "setTimeout", "clearTimeout", "performance"] });
  const scroll = document.createElement("div");
  const content = document.createElement("div");
  const page = document.createElement("div");
  page.dataset.page = "4";
  content.style.transform = "none";
  content.append(page);
  scroll.append(content);
  document.body.append(scroll);
  scroll.scrollTop = 600;
  scroll.scrollLeft = 100;
  Object.defineProperty(scroll, "clientHeight", { value: 500 });
  content.getBoundingClientRect = () => new DOMRect(-100, -600, 1000, 3000);
  page.getBoundingClientRect = () => new DOMRect(-76, -60, 800, 900);
  const originalHitTest = Object.getOwnPropertyDescriptor(document, "elementFromPoint");
  Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => page });
  const scrollRef = { current: scroll };
  const contentRef = { current: content };
  const root = createRoot(document.createElement("div"));
  const commit = vi.fn();
  const scaleForZoom = (mode: ZoomMode) => (typeof mode === "number" ? mode * CSS_PIXELS_PER_POINT : 0.5);

  function Harness() {
    const [zoom, setZoom] = useState<ZoomMode>(1);
    const { finishCommit } = usePdfZoom({
      enabled: true,
      scrollRef,
      contentRef,
      scale: scaleForZoom(zoom),
      zoom,
      scaleForZoom,
      onCommit: (next) => {
        commit(next);
        setZoom(next);
      },
    });
    useLayoutEffect(() => finishCommit(() => ({ x: 32, y: 800 })), [finishCommit, zoom]);
    return null;
  }

  try {
    act(() => root.render(<Harness />));
    act(() => {
      for (let i = 0; i < 3; i++) {
        scroll.dispatchEvent(new WheelEvent("wheel", { ctrlKey: true, clientX: 200, clientY: 150, deltaY: -50 }));
      }
    });
    expect(content.style.transform).toBe("none");
    act(() => vi.advanceTimersToNextFrame());
    const factor = Math.exp(0.3);
    expect(content.style.transform).toContain("scale(");
    expect(commit).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(250);
    });
    expect(commit).toHaveBeenCalledOnce();
    expect(commit.mock.calls[0][0]).toBeCloseTo(factor);
    expect(content.style.transform).toBe("");
    expect(scroll.scrollLeft).toBeCloseTo(32 + (200 + 76) * factor - 200);
    expect(scroll.scrollTop).toBeCloseTo(800 + (150 + 60) * factor - 150);
  } finally {
    act(() => root.unmount());
    scroll.remove();
    if (originalHitTest) Object.defineProperty(document, "elementFromPoint", originalHitTest);
    else Reflect.deleteProperty(document, "elementFromPoint");
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
