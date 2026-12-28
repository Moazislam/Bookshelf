// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useUI } from "@/stores/ui";
import { useLibrary } from "@/stores/library";
import { FloatingAddBooks, showFloatingAdd } from "@/components/layout/FloatingAddBooks";
import { pickAndImportFiles } from "@/features/documents/importer";
import { FirstBookCard } from "@/components/library/FirstBookCard";
import { EngineError, ReaderRetry } from "@/features/reading/engines/common";
import { SegmentedControl } from "./index";

vi.mock("@/features/documents/importer", () => ({
  pickAndImportFiles: vi.fn(),
  SUPPORTED_FORMATS_TEXT: "PDF, EPUB",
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

it("limits the floating import action to populated phone Home and Library", () => {
  for (const path of ["/", "/library"]) {
    expect(showFloatingAdd(true, path, true)).toBe(true);
    expect(showFloatingAdd(false, path, true)).toBe(false);
    expect(showFloatingAdd(true, path, false)).toBe(false);
  }
  for (const path of ["/notes", "/collections", "/settings", "/read/1", "/favorites"]) {
    expect(showFloatingAdd(true, path, true)).toBe(false);
  }
});

it("floats Add books without a full-width bar behind it", () => {
  act(() => root.render(<FloatingAddBooks />));
  const container = host.querySelector(".floating-import")!;
  expect(container.classList.contains("h-0")).toBe(true);
});

it("keeps the native import action and tour target when scrolling collapses its label", () => {
  act(() =>
    root.render(
      <>
        <main id="main-scroll" />
        <FloatingAddBooks />
      </>,
    ),
  );
  const main = host.querySelector("main")!;
  Object.defineProperties(main, { clientHeight: { value: 400 }, scrollHeight: { value: 800 } });
  const button = host.querySelector<HTMLButtonElement>('button[data-tour="add"]')!;
  const scroll = (top: number) =>
    act(() => {
      main.scrollTop = top;
      main.dispatchEvent(new Event("scroll"));
    });
  const compact = () => button.querySelector("span")!.classList.contains("grid-cols-[0fr]");
  expect(compact()).toBe(false);
  scroll(36);
  expect(compact()).toBe(true);
  expect(button.getAttribute("aria-label")).toBe("Add books");
  act(() => button.click());
  expect(pickAndImportFiles).toHaveBeenCalledOnce();
  scroll(34);
  expect(compact()).toBe(true);
  scroll(20);
  expect(compact()).toBe(false);
  scroll(100);
  scroll(0);
  expect(compact()).toBe(false);
});

it("hides and restores import when Android resizes either viewport for the keyboard", () => {
  const viewport = Object.assign(new EventTarget(), { scale: 1, height: 700 });
  vi.stubGlobal("visualViewport", viewport);
  vi.stubGlobal("innerHeight", 700);
  act(() =>
    root.render(
      <>
        <input />
        <FloatingAddBooks />
      </>,
    ),
  );
  const button = () => host.querySelector("button");
  host.querySelector("input")!.focus();
  const resize = (height: number) =>
    act(() => {
      viewport.height = height;
      viewport.dispatchEvent(new Event("resize"));
    });
  resize(390);
  expect(button()).toBeNull();
  resize(700);
  expect(button()).not.toBeNull();
  vi.stubGlobal("innerHeight", 390);
  resize(390);
  expect(button()).toBeNull();
  vi.stubGlobal("innerHeight", 700);
  resize(700);
  expect(button()).not.toBeNull();
});

it("replaces the empty action while a single file is being imported", () => {
  act(() => root.render(<FirstBookCard />));
  expect(host.querySelectorAll("button")).toHaveLength(1);
  act(() =>
    useUI.getState().upsertTask({
      kind: "import",
      id: "book",
      label: "Importing 1 of 1",
      detail: "كتاب.pdf",
      progress: null,
      status: "running",
    }),
  );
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
  act(() =>
    root.render(
      <MemoryRouter>
        <ReaderRetry.Provider value={retry}>
          <EngineError message="Unreadable" />
        </ReaderRetry.Provider>
      </MemoryRouter>,
    ),
  );
  expect(host.querySelector("a")?.getAttribute("href")).toBe("/library");
  act(() => host.querySelector("button")!.click());
  expect(retry).toHaveBeenCalledOnce();
});

it.each(["ltr", "rtl"])("moves focus and selection together in %s", (direction) => {
  function Range() {
    const [value, change] = useState("90");
    return <SegmentedControl value={value} onChange={change} options={["30", "90", "365"].map((n) => ({ value: n, label: n }))} />;
  }
  act(() => root.render(<Range />));
  const group = host.querySelector<HTMLElement>("[role=radiogroup]")!;
  group.style.direction = direction;
  const buttons = host.querySelectorAll("button");
  expect([...buttons].map((b) => b.tabIndex)).toEqual([-1, 0, -1]);
  buttons[1].focus();
  act(() => {
    buttons[1].dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "ArrowRight" }));
  });
  const expected = buttons[direction === "rtl" ? 0 : 2];
  expect(document.activeElement).toBe(expected);
  expect(expected.getAttribute("aria-checked")).toBe("true");
});

it("shares one indicator and hides it for a missing selection", () => {
  const width = vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(60);
  try {
    for (const value of ["a", "b", "missing"]) {
      act(() =>
        root.render(
          <SegmentedControl<string>
            options={[
              { value: "a", label: "A" },
              { value: "b", label: "B" },
            ]}
            value={value}
            onChange={() => {}}
          />,
        ),
      );
      const spans = host.querySelectorAll<HTMLElement>('[role="radiogroup"] > span[aria-hidden="true"]');
      expect(spans).toHaveLength(1);
      expect(spans[0].style.visibility).toBe(value === "missing" ? "hidden" : "");
    }
  } finally {
    width.mockRestore();
  }
});
