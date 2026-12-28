// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui";
import { api } from "@/services/api";
import type { Document, Highlight } from "@/types";
import { HighlightPopover, SelectionPopover } from "./AnnotationPopovers";
import { useReader, type PendingSelection } from "./store";

const doc = { id: "book", format: "epub", language: "en" } as Document;
const selection: PendingSelection = {
  text: "house",
  rect: { x: 200, y: 230, w: 30, h: 20 },
  anchor: { kind: "epub", cfi: "cfi", quote: { exact: "house", prefix: "", suffix: "" } },
  locator: "cfi",
  label: null,
  sortKey: 0,
};
const highlight = {
  id: "h1",
  documentId: "book",
  locator: "cfi",
  text: "house",
  color: "yellow",
  comment: null,
  sortKey: 0,
} as unknown as Highlight;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(pointer: fine)",
    addEventListener() {},
    removeEventListener() {},
  }));
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  useReader.getState().set({ selection: null, activeHighlight: null, highlights: [], doc: null });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("saves one highlight when a colour is tapped twice before the first save returns", async () => {
  let finish!: (value: Highlight) => void;
  const createHighlight = vi.spyOn(api, "createHighlight").mockImplementation(() => new Promise((resolve) => (finish = resolve)));
  useReader.getState().set({ doc, selection });
  await act(async () =>
    root.render(
      <TooltipProvider>
        <SelectionPopover />
      </TooltipProvider>,
    ),
  );
  const yellow = document.querySelector<HTMLButtonElement>('[aria-label="Highlight yellow"]')!;
  await act(async () => {
    yellow.click();
    yellow.click();
  });
  expect(createHighlight).toHaveBeenCalledOnce();
  await act(async () => finish(highlight));
  expect(useReader.getState().highlights).toHaveLength(1);
});

it("keeps a typed comment when the desktop popover is closed with Escape", async () => {
  const updateHighlight = vi
    .spyOn(api, "updateHighlight")
    .mockImplementation(async (_id, _color, comment) => ({ ...highlight, comment: comment ?? null }));
  useReader.getState().set({ doc, highlights: [highlight], activeHighlight: { id: "h1", rect: selection.rect } });
  await act(async () =>
    root.render(
      <TooltipProvider>
        <HighlightPopover onAddNote={() => {}} />
      </TooltipProvider>,
    ),
  );
  const box = document.querySelector<HTMLTextAreaElement>("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, "Remember this");
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    box.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(updateHighlight).toHaveBeenCalledWith("h1", undefined, "Remember this");
  expect(useReader.getState().activeHighlight).toBeNull();
});
