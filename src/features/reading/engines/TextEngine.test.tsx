// @vitest-environment jsdom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { api } from "@/services/api";
import type { Document } from "@/types";
import { useReader } from "../store";
import { TextEngine } from "./TextEngine";

it("keeps the first visible passage at the top when the text reflows", async () => {
  const book = { id: "reflow-md", format: "md", language: "en" } as Document;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  let resized = () => {};
  // No layout in jsdom: paragraph i is drawn at i * lineGap, and the text between paragraphs has no box.
  let lineGap = 100;
  let scroll: HTMLElement | null = null;
  const paragraphs = () => [...host.querySelectorAll(".prose-reader p")];

  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => (run(0), 0));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        resized = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(api, "readTextDocument").mockResolvedValue("First line.\n\nSecond line.\n\nThird line.\n");
  Range.prototype.getBoundingClientRect = function (this: Range) {
    const index = paragraphs().indexOf(this.startContainer.parentNode as Element);
    return index < 0 ? new DOMRect() : new DOMRect(0, index * lineGap - (scroll?.scrollTop ?? 0), 8, 16);
  };
  Object.assign(document, {
    caretRangeFromPoint: (_x: number, y: number) => {
      const range = document.createRange();
      range.setStart(paragraphs()[Math.floor((y + (scroll?.scrollTop ?? 0)) / lineGap)].firstChild!, 0);
      return range;
    },
  });
  useReader.getState().reset(book);

  try {
    await act(async () => root.render(<TextEngine doc={book} initial={null} />));
    scroll = host.firstElementChild as HTMLElement;
    const scrollTo = async (top: number) => {
      scroll!.scrollTop = top;
      await act(async () => scroll!.dispatchEvent(new Event("scroll")));
    };

    // The reader is at the start of "Second line." when a larger font doubles the line gap.
    await scrollTo(100);
    expect(useReader.getState().location?.locator).toBe("c12");
    lineGap = 200;
    await act(async () => resized());
    expect(scroll.scrollTop).toBe(200);

    await scrollTo(scroll.scrollTop);
    lineGap = 300;
    await act(async () => resized());
    expect(scroll.scrollTop).toBe(300);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    useReader.getState().reset(null);
    delete (Range.prototype as Partial<Range>).getBoundingClientRect;
    delete (document as Partial<{ caretRangeFromPoint: unknown }>).caretRangeFromPoint;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
