// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { PDFDocumentProxy } from "@/services/pdf";
import { PdfBitmapCache } from "./bitmapCache";
import { PdfPage } from "./PdfPage";
import { OVERSCAN_PRIORITY, PdfRenderQueue } from "./renderQueue";

vi.mock("@/services/api", () => ({ isMobile: () => false }));
vi.mock("@/services/pdf", () => ({
  pdfjs: {
    TextLayer: class {
      textDivs = [];
      async render() {}
      cancel() {}
      update() {}
    },
  },
}));
vi.mock("./PdfAnnotations", () => ({ PdfAnnotations: () => <div className="annotationLayer" /> }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function setup() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const drawImage = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage } as unknown as CanvasRenderingContext2D);
  const streamTextContent = vi.fn();
  const render = vi.fn(() => ({ promise: Promise.resolve(), cancel: vi.fn() }));
  const proxy = { rotate: 0, getViewport: () => ({ width: 400, height: 600, userUnit: 1 }), streamTextContent, render };
  const pdf = { getPage: async () => proxy } as unknown as PDFDocumentProxy;
  const container = document.createElement("div");
  const root = createRoot(container);
  const props = {
    pdf,
    page: 2,
    rotation: 0,
    dpr: 1,
    baseW: 400,
    baseH: 600,
    highlights: [],
    activeId: null,
    invert: false,
    onAnnotationNavigate: vi.fn(),
    onSize: vi.fn(),
    queue: new PdfRenderQueue(),
    cache: new PdfBitmapCache(),
    scrollRef: { current: container },
  };
  const mount = async (priority: number, scale: number, previewing = false) => {
    await act(async () => root.render(<PdfPage {...props} priority={priority} scale={scale} previewing={previewing} />));
  };
  const visible = () => container.querySelector<HTMLCanvasElement>('.pdf-base-canvas[style*="opacity: 1"]');
  return { root, mount, container, visible, props, drawImage, streamTextContent, render };
}

it("measures overscan and paints its preview without constructing interactive layers", async () => {
  const { root, mount, container, visible, props, streamTextContent, render } = setup();
  try {
    await mount(OVERSCAN_PRIORITY, 2);
    await act(() => vi.advanceTimersByTimeAsync(250));
    expect(props.onSize).toHaveBeenCalledWith(2, 400, 600);
    expect(visible()?.width).toBe(400);
    expect(streamTextContent).not.toHaveBeenCalled();
    expect(container.querySelector(".annotationLayer")).toBeNull();

    await mount(0, 2, true);
    expect(render).toHaveBeenCalledOnce();
    await mount(0, 2);
    expect(visible()?.width).toBe(800);
    await act(() => vi.advanceTimersByTimeAsync(250));
    expect(streamTextContent).toHaveBeenCalledOnce();
    expect(container.querySelector(".annotationLayer")).not.toBeNull();
    await mount(OVERSCAN_PRIORITY, 2);
    expect(container.querySelector(".textLayer")?.getAttribute("data-read-aloud-ready")).toBe("true");
  } finally {
    act(() => root.unmount());
  }
});

it("keeps the first paint visible until the sharp pass finishes and reuses an exact cached bitmap", async () => {
  const { root, mount, visible, props, drawImage, render } = setup();
  const bitmap = { width: 400, height: 600, close: vi.fn() };
  vi.stubGlobal("createImageBitmap", async () => bitmap);
  let finish!: () => void;
  render
    .mockImplementationOnce(() => ({ promise: Promise.resolve(), cancel: vi.fn() }))
    .mockImplementationOnce(() => ({
      promise: new Promise<void>((resolve) => {
        finish = resolve;
      }),
      cancel: vi.fn(),
    }));
  try {
    await mount(0, 2);
    expect(render).toHaveBeenCalledTimes(2);
    expect(visible()?.width).toBe(400);
    await act(async () => finish());
    expect(visible()?.width).toBe(800);
    act(() => root.render(null));
    await mount(0, 1);
    expect(drawImage).toHaveBeenCalledWith(bitmap, 0, 0);
    expect(visible()?.width).toBe(400);
    expect(render).toHaveBeenCalledTimes(2);
  } finally {
    act(() => root.unmount());
    props.cache.clear();
  }
  expect(bitmap.close).toHaveBeenCalledOnce();
});
