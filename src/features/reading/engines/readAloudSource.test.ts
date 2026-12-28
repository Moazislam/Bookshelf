// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { createDomReadAloudPage, revealReadAloudRange, useReadAloudHighlight, waitForReadAloudElement } from "./readAloudSource";

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

function mountHighlight() {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let controller!: ReturnType<typeof useReadAloudHighlight>;
  function Paint() {
    controller = useReadAloudHighlight();
    return null;
  }
  act(() => root.render(createElement(Paint)));
  return { ...controller, unmount: () => act(() => root.unmount()) };
}

class MockHighlight extends Set<Range> {
  constructor(...ranges: Range[]) {
    super(ranges);
  }
}

it("keeps offsets across block and inline markup and leaves the browser selection intact", () => {
  const viewport = document.createElement("div");
  viewport.innerHTML = "<h2>Chapter</h2>\n<p>Before <em>bold</em> after. Next.</p>";
  document.body.append(viewport);
  const highlights = new Map<string, Set<Range>>();
  vi.stubGlobal("CSS", { highlights });
  vi.stubGlobal("Highlight", MockHighlight);

  const startAt = document.createRange();
  startAt.setStart(viewport.querySelector("em")!.firstChild!, 1);
  startAt.setEnd(viewport.querySelector("em")!.firstChild!, 2);
  document.getSelection()!.addRange(startAt);
  const page = createDomReadAloudPage({ roots: () => [viewport], viewport, startAt, reveal: vi.fn() })!;
  expect(page.text).toBe("Chapter\n\nBefore bold after. Next.");
  expect(page.start).toBe(page.text.indexOf("bold") + 1);

  const controller = mountHighlight();
  controller.highlight(page, page.text.indexOf("Before"), page.text.indexOf(" Next."));
  const ranges = highlights.get("bookshelf-read-aloud");
  expect([...(ranges ?? [])].map((range) => range.toString())).toEqual(["Before ", "bold", " after."]);
  expect(document.getSelection()?.toString()).toBe("o");
  controller.unmount();
  expect(highlights.size).toBe(0);
});

it("joins PDF line wraps and respects partial selection boundaries", () => {
  const viewport = document.createElement("div");
  viewport.innerHTML = "<span>Start first</span><br>\n<span>second line. End.</span>";
  document.body.append(viewport);
  const selection = document.createRange();
  selection.setStart(viewport.children[0].firstChild!, 6);
  selection.setEnd(viewport.children[2].firstChild!, 12);
  const page = createDomReadAloudPage({ roots: () => [viewport], viewport, pdf: true, selection });
  expect(page?.text).toBe("first second line.");
});

it("rebuilds the selected sentence highlight when Find replaces reader text nodes", async () => {
  const viewport = document.createElement("div");
  viewport.innerHTML = "<p>  Before spoken words. Next.</p>";
  document.body.append(viewport);
  const highlights = new Map<string, Set<Range>>();
  vi.stubGlobal("CSS", { highlights });
  vi.stubGlobal("Highlight", MockHighlight);
  const node = viewport.firstElementChild!.firstChild as Text;
  const selection = document.createRange();
  const selected = "spoken words.";
  const start = node.data.indexOf(selected);
  selection.setStart(node, start);
  selection.setEnd(node, start + selected.length);

  const page = createDomReadAloudPage({ roots: () => [viewport], viewport, selection, reveal: vi.fn() })!;
  expect(page.text).toBe(selected);
  const controller = mountHighlight();
  try {
    controller.highlight(page, 0, page.text.length);
    viewport.innerHTML = "<p>  Before <mark>spoken</mark> words. Next.</p>";
    expect(selection.collapsed).toBe(true);
    await vi.waitFor(() => {
      expect([...(highlights.get("bookshelf-read-aloud") ?? [])].map(String)).toEqual(["spoken", " words."]);
    });
  } finally {
    controller.unmount();
  }
});

it("paints and refreshes the highlight inside the EPUB iframe", async () => {
  const viewport = document.createElement("div");
  const frame = document.createElement("iframe");
  viewport.append(frame);
  document.body.append(viewport);
  const doc = frame.contentDocument!;
  const highlights = new Map<string, Set<Range>>();
  Object.assign(frame.contentWindow!, { CSS: { highlights }, Highlight: MockHighlight });
  doc.body.innerHTML = "<p>Read this sentence.</p>";
  const page = createDomReadAloudPage({ roots: () => [doc.body], viewport, reveal: vi.fn() })!;
  const controller = mountHighlight();
  try {
    controller.highlight(page, 0, page.text.length);
    expect([...(highlights.get("bookshelf-read-aloud") ?? [])].map(String)).toEqual(["Read this sentence."]);
    doc.body.innerHTML = "<p><em>Read</em> this sentence.</p>";
    await vi.waitFor(() => {
      expect([...(highlights.get("bookshelf-read-aloud") ?? [])].map(String)).toEqual(["Read", " this sentence."]);
    });
  } finally {
    controller.unmount();
  }
  expect(highlights.size).toBe(0);
});

it("keeps the fallback highlight aligned when an EPUB iframe scrolls", async () => {
  const viewport = document.createElement("div");
  const frame = document.createElement("iframe");
  viewport.append(frame);
  document.body.append(viewport);
  const doc = frame.contentDocument!;
  const view = frame.contentWindow! as Window & typeof globalThis;
  doc.body.textContent = "Read this sentence.";
  Object.defineProperties(viewport, { clientWidth: { value: 100 }, clientHeight: { value: 100 } });
  vi.spyOn(viewport, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 100, 100));
  vi.spyOn(frame, "getBoundingClientRect").mockReturnValue(new DOMRect(20, 30, 80, 70));
  let textTop = 8;
  Object.defineProperty(view.Range.prototype, "getClientRects", {
    value: () => [new DOMRect(4, textTop, 50, 10)],
    configurable: true,
  });

  const page = createDomReadAloudPage({ roots: () => [doc.body], viewport, reveal: vi.fn() })!;
  const controller = mountHighlight();
  const mark = () => document.querySelector<HTMLElement>("body > div[aria-hidden='true'] > div");
  try {
    controller.highlight(page, 0, page.text.length);
    expect(mark()?.style.left).toBe("24px");
    expect(mark()?.style.top).toBe("38px");
    textTop = 2;
    view.dispatchEvent(new view.Event("scroll"));
    await vi.waitFor(() => expect(mark()?.style.top).toBe("32px"));
  } finally {
    delete (view.Range.prototype as Partial<Range>).getClientRects;
    controller.unmount();
  }
  expect(mark()).toBeNull();
});

it("waits for EPUB navigation even when the target section is already mounted", async () => {
  const viewport = document.createElement("div");
  const page = document.createElement("iframe");
  viewport.append(page);
  document.body.append(viewport);
  let finish!: () => void;
  const displayed = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const controller = new AbortController();
  const waiting = waitForReadAloudElement(viewport, () => page, controller.signal, displayed);
  const settled = vi.fn();
  void waiting.then(settled);
  await Promise.resolve();
  expect(settled).not.toHaveBeenCalled();
  finish();
  await expect(waiting).resolves.toBe(page);
});

function revealView(height: number) {
  const view = document.createElement("div");
  Object.defineProperties(view, { clientWidth: { value: 400 }, clientHeight: { value: height } });
  vi.spyOn(view, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, height));
  view.scrollBy = vi.fn() as unknown as HTMLElement["scrollBy"];
  return view;
}

function sentenceLines(...lines: [top: number, height: number][]) {
  return {
    startContainer: document.body,
    getClientRects: () => lines.map(([top, height]) => new DOMRect(10, top, 300, height)),
  } as unknown as Range;
}

it("leaves a sentence alone while all of its lines are in view", () => {
  const view = revealView(500);
  revealReadAloudRange(sentenceLines([100, 20], [120, 20]), view);
  expect(view.scrollBy).not.toHaveBeenCalled();
});

it("scrolls when only the last line of a wrapped sentence is hidden", () => {
  const view = revealView(500);
  revealReadAloudRange(sentenceLines([470, 20], [490, 20]), view);
  // Both lines (40px) are centred: 470 - (500 - 40) / 2.
  expect(view.scrollBy).toHaveBeenCalledWith({ top: 240, left: 0, behavior: "instant" });
});

it("starts at the first line when a sentence is taller than the view", () => {
  const view = revealView(100);
  revealReadAloudRange(sentenceLines([300, 60], [360, 60]), view);
  expect(view.scrollBy).toHaveBeenCalledWith({ top: 300, left: 0, behavior: "instant" });
});

it("scrolls up only a little when a sentence is cut off at the top", () => {
  const view = revealView(500);
  // Centring here would scroll up 238px: on a short document that is a jump to the start.
  revealReadAloudRange(sentenceLines([-8, 20], [12, 20]), view);
  expect(view.scrollBy).toHaveBeenCalledWith({ top: -20, left: 0, behavior: "instant" });
});
