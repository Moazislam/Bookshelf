// @vitest-environment jsdom

import { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { PageScrubber } from "./PageScrubber";
import { useReader } from "./store";

it("reveals from the reader edge without consuming content input", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const surface = createRef<HTMLDivElement>();
  const host = document.createElement("div");
  const root = createRoot(host);
  const goToPage = vi.fn();
  const clickLink = vi.fn((event: React.MouseEvent) => event.preventDefault());
  const location = { locator: "1", label: "Page 1", progress: 0, page: 1, total: 2 };
  useReader.setState({
    location,
    engine: { goToPage, goTo: vi.fn(), goToHighlight: vi.fn(), next: vi.fn(), prev: vi.fn(), bookmarkTarget: vi.fn() },
  });
  try {
    act(() =>
      root.render(
        <>
          <div ref={surface}>
            <a href="#section" onClick={clickLink}>
              Section
            </a>
          </div>
          <PageScrubber surface={surface} />
        </>,
      ),
    );
    const link = host.querySelector("a")!;
    const scrubber = host.querySelector("[data-page-scrubber]")!;
    vi.spyOn(surface.current!, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 600));
    vi.spyOn(scrubber.firstElementChild!, "getBoundingClientRect").mockReturnValue(new DOMRect(354, 12, 36, 576));

    const moveAtEdge = (buttons: number) =>
      link.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          cancelable: true,
          pointerType: "mouse",
          clientX: 398,
          clientY: 200,
          buttons,
        }),
      );
    act(() => {
      expect(moveAtEdge(1)).toBe(true);
    });
    expect(scrubber.getAttribute("aria-hidden")).toBe("true");
    act(() => {
      expect(moveAtEdge(0)).toBe(true);
    });
    expect(scrubber.getAttribute("aria-hidden")).toBe("false");
    link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(clickLink).toHaveBeenCalledOnce();
    expect(goToPage).not.toHaveBeenCalled();

    act(() => useReader.setState({ location: { ...location, total: 1 } }));
    expect(host.querySelector("[data-page-scrubber]")).toBeNull();
  } finally {
    act(() => root.unmount());
    useReader.getState().reset(null);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
