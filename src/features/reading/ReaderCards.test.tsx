// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import ePub, { type Book, type Contents } from "epubjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui";
import { DefineHost } from "@/features/dictionary/DefineCard";
import { useDefine } from "@/features/dictionary/store";
import { TranslateCard } from "@/features/translate/TranslateCard";
import { api, fileUrl } from "@/services/api";
import { useSettings } from "@/stores/settings";
import type { Document } from "@/types";
import { SelectionPopover } from "./AnnotationPopovers";
import { shouldHandleReaderNavigation } from "./cardFocus";
import { EpubEngine } from "./engines/EpubEngine";
import { ReadingTypographyContext } from "./engines/common";
import { useReader, type PendingSelection } from "./store";
import { typographyFromSettings } from "./typography";

vi.mock("epubjs", () => ({ default: vi.fn() }));

const book = { id: "test-book", format: "epub", language: "en" } as Document;
const selection: PendingSelection = {
  text: "house",
  rect: { x: 200, y: 230, w: 30, h: 20 },
  anchor: { kind: "epub", cfi: "test-cfi", quote: { exact: "house", prefix: "A ", suffix: "" } },
  locator: "test-cfi",
  label: null,
  sortKey: 0,
};

describe("reader cards", () => {
  let container: HTMLDivElement;
  let root: Root;
  let phone = false;
  const readerKeyDown = vi.fn();

  beforeEach(() => {
    phone = false;
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("matchMedia", (query: string) => ({
      get matches() {
        return query === "(pointer: fine)" || phone;
      },
      addEventListener() {},
      removeEventListener() {},
    }));
    vi.stubGlobal("innerHeight", 450);
    vi.spyOn(api, "languageStatus").mockResolvedValue([
      { id: "dict-en", kind: "dictionary", label: "English", sizeBytes: 1, installed: true },
    ]);
    vi.spyOn(api, "dictionaryLookup").mockResolvedValue([
      {
        headword: "house",
        pos: "noun",
        ipa: null,
        part: null,
        senses: Array.from({ length: 60 }, () => "A building for human habitation."),
        wiktionaryUrl: "https://en.wiktionary.org/wiki/house",
      },
    ]);
    useReader.getState().reset(book);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    readerKeyDown.mockClear();
    window.addEventListener("keydown", readerKeyDown);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    window.removeEventListener("keydown", readerKeyDown);
    useReader.getState().reset(null);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function escape(target: Element) {
    const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    target.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(readerKeyDown).not.toHaveBeenCalled();
  }

  function checkPageTurnKey(target: HTMLElement, handledByReader: boolean) {
    target.focus();
    expect(document.activeElement).toBe(target);
    const event = new KeyboardEvent("keydown", { key: "PageDown", bubbles: true, cancelable: true });
    target.dispatchEvent(event);
    expect(shouldHandleReaderNavigation(event)).toBe(handledByReader);
    expect(event.defaultPrevented).toBe(false);
    readerKeyDown.mockClear();
  }

  it("opens Define from the live EPUB iframe range before the selected event", async () => {
    const frame = document.createElement("iframe");
    const registerContent = vi.fn();
    const cfiFromRange = vi.fn(() => "test-cfi");
    let contents: Pick<Contents, "document" | "cfiFromRange"> | undefined;
    let firstDisplayStyle: { lang: string; width: string; hyphens: string } | undefined;
    const rendition = {
      settings: { layout: "reflowable" },
      hooks: { content: { register: registerContent } },
      on: vi.fn(),
      getContents: () => (contents ? [contents] : []),
      display: vi.fn(async () => {
        if (contents) return;
        const frameDoc = frame.contentDocument!;
        frameDoc.documentElement.setAttribute("xml:lang", "fr-CA");
        contents = { document: frameDoc, cfiFromRange };
        registerContent.mock.calls[0][0](contents);
        firstDisplayStyle = {
          lang: frameDoc.body.lang,
          width: frameDoc.body.style.getPropertyValue("--bookshelf-line-length"),
          hyphens: frameDoc.body.style.hyphens,
        };
      }),
      destroy: vi.fn(),
    };
    vi.mocked(ePub).mockReturnValue({
      ready: Promise.resolve(),
      loaded: { navigation: Promise.resolve({ toc: [] }), metadata: Promise.resolve({ language: "en" }) },
      renderTo: (host: HTMLElement) => {
        host.append(frame);
        return rendition;
      },
      locations: { load: vi.fn(), length: () => 0 },
      spine: { get: () => ({ href: "chapter.xhtml", index: 0 }) },
      destroy: vi.fn(),
    } as unknown as Book);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(new ArrayBuffer(0))));
    vi.spyOn(fileUrl, "document").mockReturnValue("/book.epub");
    vi.spyOn(api, "cacheGet").mockResolvedValue("[]");

    const typography = { ...typographyFromSettings(useSettings.getState().values), width: "narrow", align: "justify" } as const;
    await act(async () =>
      root.render(
        <ReadingTypographyContext value={typography}>
          <EpubEngine doc={book} initial={null} />
          <DefineHost />
        </ReadingTypographyContext>,
      ),
    );
    expect(firstDisplayStyle).toEqual({ lang: "fr-CA", width: "55ch", hyphens: "auto" });
    const frameDoc = frame.contentDocument!;
    vi.spyOn(frame, "getBoundingClientRect").mockReturnValue(new DOMRect(120, 160, 500, 200));
    frameDoc.body.textContent = "A house in the woods.";
    const range = frameDoc.createRange();
    range.setStart(frameDoc.body.firstChild!, 2);
    range.setEnd(frameDoc.body.firstChild!, 7);
    Object.assign(range, { getBoundingClientRect: () => new DOMRect(80, 70, 30, 20) });
    frameDoc.getSelection()!.addRange(range);
    frame.focus();
    expect(useReader.getState().selection).toBeNull();

    await act(async () => frameDoc.body.dispatchEvent(new MouseEvent("dblclick", { clientX: 85, clientY: 80, bubbles: true })));

    expect(cfiFromRange).toHaveBeenCalledWith(range);
    expect(useReader.getState().selection).toMatchObject({ ...selection, anchor: { ...selection.anchor, href: "chapter.xhtml" } });
    const card = document.querySelector<HTMLElement>('[aria-label="Define"]')!;
    expect(document.activeElement).toBe(card);
    await act(async () => escape(card));
    expect(useReader.getState().selection?.text).toBe("house");
    expect(document.activeElement).toBe(frame);
  });

  it("uses the roomier side for a long definition and restores the toolbar trigger", async () => {
    useReader.getState().set({ selection });
    await act(async () =>
      root.render(
        <TooltipProvider>
          <SelectionPopover />
          <DefineHost />
        </TooltipProvider>,
      ),
    );
    const trigger = document.querySelector<HTMLButtonElement>("button[data-define-trigger]")!;
    await act(async () => {
      trigger.focus();
      trigger.click();
    });

    const card = document.querySelector<HTMLElement>("[data-define-card]")!;
    expect(card.style.bottom).toBe("230px");
    expect(card.style.maxHeight).toBe("212px");
    expect(card.querySelectorAll("li")).toHaveLength(60);
    const action = card.querySelector("button")!;
    expect(action.textContent).toContain("View on Wiktionary");
    checkPageTurnKey(action, false);

    await act(async () => {
      window.innerHeight = 700;
      window.dispatchEvent(new Event("resize"));
    });
    expect(card.style.top).toBe("260px");
    expect(card.style.maxHeight).toBe("340px");
    await act(async () => escape(card));
    expect(useDefine.getState().request).toBeNull();
    expect(useReader.getState().selection).toBe(selection);
    expect(document.activeElement).toBe(document.querySelector("[data-define-trigger]"));
    checkPageTurnKey(document.activeElement as HTMLElement, true);
  });

  it.each(["desktop", "phone"])("focuses Translate and returns focus to the reader on %s", async (layout) => {
    phone = layout === "phone";
    useReader.getState().set({ selection });
    await act(async () =>
      root.render(
        <TooltipProvider>
          <main data-reader-surface="" tabIndex={-1} />
          <TranslateCard />
          <SelectionPopover />
        </TooltipProvider>,
      ),
    );
    const trigger = document.querySelector<HTMLButtonElement>('button[aria-label="Translate"]')!;
    await act(async () => {
      trigger.focus();
      trigger.click();
    });
    const card = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(card.contains(document.activeElement)).toBe(true);
    checkPageTurnKey(card, false);
    await act(async () => escape(document.activeElement!));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(document.contains(card)).toBe(false);
    expect(document.activeElement).toBe(document.querySelector("[data-reader-surface]"));
  });

  it.each(["Define", "Translate"])("releases native selection before showing %s on phones", async (action) => {
    phone = true;
    const clearSelection = vi.fn();
    useReader.getState().set({
      selection,
      engine: { clearSelection, goTo: vi.fn(), goToHighlight: vi.fn(), next: vi.fn(), prev: vi.fn(), bookmarkTarget: () => null },
    });
    await act(async () =>
      root.render(
        <TooltipProvider>
          <main data-reader-surface="" tabIndex={-1}>
            house
          </main>
          <SelectionPopover />
          <DefineHost />
          <TranslateCard />
        </TooltipProvider>,
      ),
    );
    const surface = document.querySelector<HTMLElement>("[data-reader-surface]")!;
    window.getSelection()!.selectAllChildren(surface);
    expect(window.getSelection()!.toString()).toBe("house");
    const trigger = document.querySelector<HTMLButtonElement>('button[aria-label="' + action + '"]')!;
    await act(async () => {
      trigger.focus();
      trigger.click();
    });
    expect(clearSelection).toHaveBeenCalledOnce();
    expect(window.getSelection()!.isCollapsed).toBe(true);
    expect(useReader.getState().selection).toBeNull();
    expect(trigger.isConnected).toBe(false);
    if (action === "Define") expect(useDefine.getState().request?.word).toBe("house");
    const card = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(card.contains(document.activeElement)).toBe(true);
    await act(async () => escape(document.activeElement!));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(document.activeElement).toBe(surface);
  });
});
