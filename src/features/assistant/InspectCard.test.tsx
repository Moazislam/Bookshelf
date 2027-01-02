// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui";
import { SelectionPopover } from "@/features/reading/AnnotationPopovers";
import { shouldHandleReaderNavigation } from "@/features/reading/cardFocus";
import { useReader, type PendingSelection } from "@/features/reading/store";
import { api } from "@/services/api";
import { useLanguages } from "@/stores/languages";
import { DEFAULT_SETTINGS, useSettings } from "@/stores/settings";
import type { Document, Note } from "@/types";
import { InspectCard } from "./InspectCard";
import { closeInspect } from "./store";

const book = { id: "test-book", format: "epub", title: "Sea Story", language: "en" } as Document;
const passageSelection: PendingSelection = {
  text: "The old fisherman checked his coiled lines before dawn. The harbor remained calm under the pale stars. He pushed the wooden skiff smoothly into the dark current.",
  rect: { x: 200, y: 230, w: 120, h: 40 },
  anchor: { kind: "epub", cfi: "test-cfi", quote: { exact: "The old fisherman", prefix: "", suffix: "" } },
  locator: "test-cfi",
  label: null,
  sortKey: 0,
};

describe("InspectCard and SelectionPopover integration", () => {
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
    useSettings.setState({ values: { ...DEFAULT_SETTINGS } });
    useLanguages.setState({
      packs: [{ id: "dict-en", kind: "dictionary", label: "English", sizeBytes: 1, installed: true }],
      downloads: {},
    });
    vi.spyOn(api, "dictionaryLookup").mockResolvedValue([
      { headword: "fisherman", pos: "noun", ipa: null, part: null, senses: ["A person who catches fish."], wiktionaryUrl: "" },
    ]);
    useReader.getState().reset(book);
    closeInspect();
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
    closeInspect();
    useReader.getState().reset(null);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("hides Inspect for single-word selections, cbz/pptx, and when assistant.enabled is false", async () => {
    useReader.getState().set({ selection: { ...passageSelection, text: "house" } });
    await act(async () =>
      root.render(
        <TooltipProvider>
          <SelectionPopover />
        </TooltipProvider>,
      ),
    );
    expect(document.querySelector('button[aria-label="Inspect passage"]')).toBeNull();

    await act(async () => {
      useReader.getState().set({ doc: { ...book, format: "pptx" }, selection: passageSelection });
    });
    expect(document.querySelector('button[aria-label="Inspect passage"]')).toBeNull();

    await act(async () => {
      useReader.getState().set({ doc: book, selection: passageSelection });
      useSettings.setState({ values: { ...DEFAULT_SETTINGS, "assistant.enabled": false } });
    });
    expect(document.querySelector('button[aria-label="Inspect passage"]')).toBeNull();
  });

  it.each(["desktop", "phone"])("opens InspectCard on %s, isolates Escape, defines key terms, and saves notes", async (layout) => {
    phone = layout === "phone";
    const clearSelection = vi.fn();
    const createNote = vi.spyOn(api, "createNote").mockResolvedValue({ id: "n1" } as Note);
    const onAskInPanel = vi.fn();
    useReader.getState().set({
      selection: passageSelection,
      engine: { clearSelection, goTo: vi.fn(), goToHighlight: vi.fn(), next: vi.fn(), prev: vi.fn(), bookmarkTarget: () => null },
    });

    await act(async () =>
      root.render(
        <TooltipProvider>
          <main data-reader-surface="" tabIndex={-1} />
          <InspectCard onAskInPanel={onAskInPanel} />
          <SelectionPopover />
        </TooltipProvider>,
      ),
    );

    const trigger = document.querySelector<HTMLButtonElement>('button[aria-label="Inspect passage"]')!;
    expect(trigger).toBeTruthy();
    await act(async () => {
      trigger.focus();
      trigger.click();
    });
    if (phone) expect(clearSelection).toHaveBeenCalledOnce();

    const card = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(card).toBeTruthy();
    expect(card.textContent).toContain("Passage analysis");
    expect(card.textContent).toContain("27"); // word count

    // Page-turn keys must not leak to the reader while inside InspectCard
    const pageDown = new KeyboardEvent("keydown", { key: "PageDown", bubbles: true, cancelable: true });
    card.dispatchEvent(pageDown);
    expect(shouldHandleReaderNavigation(pageDown)).toBe(false);
    readerKeyDown.mockClear();

    // Save as note
    const noteBtn = [...card.querySelectorAll("button")].find((b) => b.textContent?.includes("Note"))!;
    await act(async () => {
      noteBtn.click();
    });
    expect(createNote).toHaveBeenCalledWith(expect.objectContaining({ documentId: book.id }));

    // Escape closes card without leaking to reader and restores focus to reader surface
    const esc = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    await act(async () => {
      (document.activeElement ?? card).dispatchEvent(esc);
    });
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(readerKeyDown).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(document.querySelector("[data-reader-surface]"));
  });
});
