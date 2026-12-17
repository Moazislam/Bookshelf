// @vitest-environment jsdom

import { renderAsync } from "docx-preview";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { fileUrl } from "@/services/api";
import type { Document } from "@/types";
import type { ReadingTypography } from "../typography";
import { useReader } from "../store";
import { ReadingTypographyContext } from "./common";
import { DocxEngine } from "./DocxEngine";

vi.mock("docx-preview", () => ({ renderAsync: vi.fn() }));

it("keeps DOCX content and its generated stylesheet inside the sandboxed reader frame", async () => {
  const book = { id: "test-docx", format: "docx", language: "de-DE" } as Document;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);

  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("")));
  vi.spyOn(fileUrl, "document").mockReturnValue("/book.docx");
  useReader.getState().reset(book);

  // docx-preview builds nodes with the global document before appending them to its targets.
  const stylesheet = document.createElement("style");
  stylesheet.id = "test-docx-stylesheet";
  stylesheet.textContent = "p { color: rgb(1, 2, 3); }";
  const content = document.createElement("div");
  content.className = "bs-docx-wrapper";
  content.innerHTML = '<section class="bs-docx"><article><p>A Word document.</p></article></section>';
  vi.mocked(renderAsync).mockImplementation(async (_data, body, styles) => {
    styles?.append(stylesheet);
    body.append(content);
  });

  try {
    await act(async () => root.render(<DocxEngine doc={book} initial={null} />));

    const frame = host.querySelector("iframe");
    expect(frame?.getAttribute("sandbox")).toBe("allow-same-origin");
    const frameDocument = frame?.contentDocument;
    // Pages lay out in standards mode, as they did in the app document.
    expect(frameDocument?.compatMode).toBe("CSS1Compat");
    expect(renderAsync).toHaveBeenCalledOnce();
    const [, body, styles] = vi.mocked(renderAsync).mock.calls[0];
    expect(body.ownerDocument).toBe(frameDocument);
    expect(styles?.ownerDocument).toBe(frameDocument);
    expect(frameDocument?.getElementById(stylesheet.id)).toBe(stylesheet);
    expect(frameDocument?.body.contains(content)).toBe(true);
    expect(body.lang).toBe("de-DE");
    expect(document.getElementById(stylesheet.id)).toBeNull();
    expect(document.body.contains(content)).toBe(false);

    await act(async () => useReader.getState().set({ findQuery: "Word" }));
    expect(frameDocument?.querySelector("mark.bs-search")?.textContent).toBe("Word");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    useReader.getState().reset(null);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it("keeps the first visible passage at the top when the text reflows", async () => {
  const book = { id: "reflow-docx", format: "docx", language: "en" } as Document;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const typography: ReadingTypography = {
    font: "literata",
    fontSize: 100,
    lineHeight: 1.65,
    align: "left",
    width: "medium",
    theme: "light",
  };
  const render = (fontSize: number) =>
    root.render(
      <ReadingTypographyContext.Provider value={{ ...typography, fontSize }}>
        <DocxEngine doc={book} initial={null} />
      </ReadingTypographyContext.Provider>,
    );
  let resized = () => {};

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
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("")));
  vi.spyOn(fileUrl, "document").mockReturnValue("/book.docx");
  useReader.getState().reset(book);
  vi.mocked(renderAsync).mockImplementation(async (_data, body) => {
    const content = body.ownerDocument.createElement("div");
    content.className = "bs-docx-wrapper";
    content.innerHTML = '<section class="bs-docx"><article><p>First line.</p><p>Second line.</p><p>Third line.</p></article></section>';
    body.append(content);
  });

  try {
    await act(async () => render(100));
    const frame = host.querySelector("iframe")!;
    const frameDocument = frame.contentDocument!;
    const scroll = host.querySelector<HTMLElement>("[data-docx-scroll]")!;
    // No layout in jsdom: paragraph i is drawn at i * lineGap in the frame, and the frame moves up as the reader scrolls.
    let lineGap = 100;
    const lines = () => [...frameDocument.querySelectorAll("article p")].map((p) => p.firstChild!);
    vi.spyOn(frame, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, -scroll.scrollTop, 800, 3 * lineGap));
    const FrameRange = (frameDocument.defaultView as typeof window).Range;
    FrameRange.prototype.getBoundingClientRect = function (this: Range) {
      return new DOMRect(0, lines().indexOf(this.startContainer as ChildNode) * lineGap, 8, 16);
    };
    Object.assign(frameDocument, {
      caretRangeFromPoint: (_x: number, y: number) => {
        const range = frameDocument.createRange();
        range.setStart(lines()[Math.floor(y / lineGap)], 0);
        return range;
      },
    });
    const scrollTo = async (top: number) => {
      scroll.scrollTop = top;
      await act(async () => scroll.dispatchEvent(new Event("scroll")));
    };

    try {
      // The reader is at the start of "Second line." when a larger font doubles the line gap.
      await scrollTo(100);
      lineGap = 200;
      await act(async () => render(150));
      expect(scroll.scrollTop).toBe(200);

      // A narrower window reflows the text again.
      await scrollTo(scroll.scrollTop);
      lineGap = 300;
      await act(async () => resized());
      expect(scroll.scrollTop).toBe(300);
    } finally {
      delete (FrameRange.prototype as Partial<Range>).getBoundingClientRect;
    }
  } finally {
    await act(async () => root.unmount());
    host.remove();
    useReader.getState().reset(null);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
