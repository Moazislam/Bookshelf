// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useUI } from "@/stores/ui";
import { useLibrary } from "@/stores/library";
import { FirstBookCard } from "@/components/library/FirstBookCard";
import { EngineError, ReaderRetry } from "@/features/reading/engines/common";
import { SegmentedControl } from "./index";

vi.mock("@/features/documents/importer", () => ({
  pickAndImportFiles: vi.fn(), SUPPORTED_FORMATS_TEXT: "PDF, EPUB",
}));

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  useUI.setState({ tasks: {} });
  useLibrary.setState({ loadFailed: false });
  vi.unstubAllGlobals();
});

it("replaces the empty action while a single file is being imported", () => {
  act(() => root.render(<FirstBookCard />));
  expect(host.querySelectorAll("button")).toHaveLength(1);
  act(() => useUI.getState().upsertTask({
    kind: "import", id: "book", label: "Importing 1 of 1", detail: "كتاب.pdf", progress: null, status: "running",
  }));
  expect(host.querySelector('[role="status"]')?.textContent).toContain("كتاب.pdf");
  expect(host.querySelector("button, [role=progressbar]")).toBeNull();
  act(() => useUI.getState().removeTask("book"));
  expect(host.querySelector("button")?.textContent).toContain("Add books");
});

it("offers a refresh instead of suggesting an empty library on load failure", () => {
  useLibrary.setState({ loadFailed: true });
  act(() => root.render(<FirstBookCard welcome />));
  expect(host.querySelector("button")?.textContent).toBe("Try again");
  expect(host.textContent).not.toContain("Add your first book");
});

it("offers a local retry and library exit in a failed reader", () => {
  const retry = vi.fn();
  act(() => root.render(
    <MemoryRouter><ReaderRetry.Provider value={retry}><EngineError message="Unreadable" /></ReaderRetry.Provider></MemoryRouter>,
  ));
  expect(host.querySelector("a")?.getAttribute("href")).toBe("/library");
  act(() => host.querySelector("button")!.click());
  expect(retry).toHaveBeenCalledOnce();
});

it.each(["ltr", "rtl"])("moves focus and selection together in %s", direction => {
  function Range() {
    const [value, change] = useState("90");
    return <SegmentedControl value={value} onChange={change} options={["30","90","365"].map(n => ({ value: n, label: n }))} />;
  }
  act(() => root.render(<Range />));
  const group = host.querySelector<HTMLElement>("[role=radiogroup]")!;
  group.style.direction = direction;
  const buttons = host.querySelectorAll("button");
  expect([...buttons].map(b => b.tabIndex)).toEqual([-1, 0, -1]);
  buttons[1].focus();
  act(() => { buttons[1].dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "ArrowRight" })); });
  const expected = buttons[direction === "rtl" ? 0 : 2];
  expect(document.activeElement).toBe(expected);
  expect(expected.getAttribute("aria-checked")).toBe("true");
});
