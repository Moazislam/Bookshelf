// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Checkbox, Disclosure } from "./index";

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
});

it("Disclosure toggles aria-expanded and its content", () => {
  act(() => root.render(<Disclosure title="Details">Hidden text</Disclosure>));
  const button = host.querySelector("button")!;
  expect(button.getAttribute("aria-expanded")).toBe("false");
  expect(host.textContent).not.toContain("Hidden text");
  act(() => button.click());
  expect(button.getAttribute("aria-expanded")).toBe("true");
  expect(host.textContent).toContain("Hidden text");
  expect(host.querySelector("#" + CSS.escape(button.getAttribute("aria-controls")!))).not.toBeNull();
  act(() => button.click());
  expect(button.getAttribute("aria-expanded")).toBe("false");
});

it("Checkbox toggles through its label", () => {
  const changes: boolean[] = [];
  act(() => root.render(<Checkbox label="Favorites only" onChange={(e) => changes.push(e.target.checked)} />));
  const label = host.querySelector("label")!;
  act(() => label.click());
  expect(changes).toEqual([true]);
  expect(host.querySelector<HTMLInputElement>("input")!.checked).toBe(true);
});

it("keeps closing content inert and cancels unmount on reopen", () => {
  vi.useFakeTimers();
  try {
    act(() =>
      root.render(
        <Disclosure title="Details" defaultOpen>
          Body
        </Disclosure>,
      ),
    );
    const button = host.querySelector("button")!;
    const panel = document.getElementById(button.getAttribute("aria-controls")!)!;
    act(() => button.click());
    expect(panel.hasAttribute("inert")).toBe(true);
    expect(panel.textContent).toBe("Body");
    act(() => button.click());
    act(() => vi.runAllTimers());
    expect(panel.textContent).toBe("Body");
    expect(panel.hasAttribute("inert")).toBe(false);
    act(() => button.click());
    act(() => vi.runAllTimers());
    expect(panel.textContent).toBe("");
    expect(panel.isConnected).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});
