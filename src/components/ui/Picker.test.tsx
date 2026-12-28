// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Picker } from "./Picker";

const media = Object.assign(new EventTarget(), { matches: true });
let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => media);
  media.matches = true;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("opens a themed section sheet, preserves the choice on cancel and selects a new section", async () => {
  const change = vi.fn();
  await act(async () =>
    root.render(
      <Picker
        sectionNav
        title="Settings section"
        value="appearance"
        onChange={change}
        options={[
          { id: "appearance", label: "Appearance" },
          { id: "reading", label: "Reading" },
        ]}
      />,
    ),
  );
  expect(host.querySelector("select")).toBeNull();
  const trigger = host.querySelector("button")!;
  await act(async () => trigger.click());
  expect(document.querySelector('[role="dialog"] [aria-pressed="true"]')?.textContent).toBe("Appearance");
  await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click());
  expect(change).not.toHaveBeenCalled();
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  await act(async () => trigger.click());
  await act(async () => document.querySelector<HTMLButtonElement>('[role="dialog"] [aria-pressed="false"]')!.click());
  expect(change).toHaveBeenCalledWith("reading");
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
});

it("retains numeric PDF zoom values in the desktop menu", async () => {
  media.matches = false;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const change = vi.fn();
  await act(async () =>
    root.render(
      <Picker
        title="Default zoom"
        value="fit-width"
        onChange={change}
        options={[
          { id: "fit-width", label: "Fit width" },
          { id: 1.25, label: "125%" },
        ]}
      />,
    ),
  );
  const trigger = host.querySelector("button")!;
  await act(async () => trigger.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter" })));
  const item = document.querySelector<HTMLDivElement>('[role="menuitemcheckbox"][aria-checked="false"]')!;
  expect(item.textContent).toBe("125%");
  await act(async () => item.click());
  expect(change).toHaveBeenCalledWith(1.25);
});

it("filters long lists and returns a document ID even with duplicate titles", async () => {
  const change = vi.fn();
  const options = Array.from({ length: 20 }, (_, i) => ({ id: i, label: i > 17 ? "Shared" : "Book " + i }));
  await act(async () => root.render(<Picker title="Document" value={0} onChange={change} options={options} />));
  await act(async () => host.querySelector("button")!.click());
  const search = document.querySelector<HTMLInputElement>('input[type="search"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "shared");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const matches = document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button[aria-pressed]');
  expect(matches).toHaveLength(2);
  await act(async () => matches[1].click());
  expect(change).toHaveBeenCalledWith(19);
});

it("keeps multi-choice menus open and respects disabled controls", async () => {
  const change = vi.fn();
  const options = [{ id: "stats", label: "Statistics", checked: true }];
  const render = (disabled: boolean) =>
    root.render(<Picker title="Show sections" disabled={disabled} options={options} onChange={change} />);
  await act(async () => render(true));
  const trigger = host.querySelector("button")!;
  await act(async () => trigger.click());
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await act(async () => render(false));
  await act(async () => trigger.click());
  await act(async () => document.querySelector<HTMLButtonElement>('[role="dialog"] button[aria-pressed]')!.click());
  expect(change).toHaveBeenCalledWith("stats");
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
});

it("keeps the search and results above a keyboard that resizes only the visual viewport", async () => {
  const viewport = Object.assign(new EventTarget(), { scale: 1, height: 800, offsetTop: 0 });
  vi.stubGlobal("innerHeight", 800);
  vi.stubGlobal("visualViewport", viewport);
  const options = Array.from({ length: 17 }, (_, id) => ({ id, label: "Voice " + id }));
  await act(async () => root.render(<Picker title="Voice" value={0} onChange={vi.fn()} options={options} />));
  await act(async () => host.querySelector("button")!.click());
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  expect(dialog.querySelector("input")).toBeTruthy();
  act(() => {
    viewport.height = 500;
    viewport.offsetTop = 12;
    viewport.dispatchEvent(new Event("resize"));
  });
  expect(dialog.style.bottom).toBe("288px");
  expect(dialog.style.maxHeight).toBe("476px");
  act(() => {
    viewport.scale = 1.0001;
    viewport.height = 480;
    window.dispatchEvent(new Event("resize"));
  });
  expect(dialog.style.bottom).toBe("308px");
  act(() => {
    viewport.scale = 1.2;
    viewport.dispatchEvent(new Event("resize"));
  });
  expect(dialog.style.bottom).toBe("308px");
  viewport.scale = 1;
  act(() => {
    viewport.height = 800;
    viewport.offsetTop = 0;
    viewport.dispatchEvent(new Event("resize"));
  });
  expect(dialog.style.bottom).toBe("");
  expect(dialog.style.maxHeight).toBe("");
});
