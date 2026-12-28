// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useUI } from "@/stores/ui";
import { BottomNav } from "./BottomNav";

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
  useUI.setState({ mobileNavOpen: false });
});

function renderAt(path: string) {
  act(() =>
    root.render(
      <MemoryRouter initialEntries={[path]}>
        <BottomNav />
      </MemoryRouter>,
    ),
  );
}

const more = () => host.querySelector('[data-tour="more"]')!;
const current = () => [...host.querySelectorAll('[aria-current="page"]')].map((a) => a.textContent);

it.each([
  ["/", ["Home"]],
  ["/library", ["Library"]],
  ["/collections/x", ["Collections"]],
])("highlights only the current tab at %s", (path, tabs) => {
  renderAt(path);
  expect(current()).toEqual(tabs);
  expect(more().className).not.toContain("bg-accent-soft");
});

it("highlights the More island on secondary routes", () => {
  renderAt("/settings");
  expect(current()).toEqual([]);
  expect(more().className).toContain("bg-accent-soft");
});

it("keeps the current tab while the drawer is open", () => {
  useUI.setState({ mobileNavOpen: true });
  renderAt("/library");
  expect(current()).toEqual(["Library"]);
  expect(more().className).toContain("bg-accent-soft");
  expect(more().getAttribute("aria-expanded")).toBe("true");
});
