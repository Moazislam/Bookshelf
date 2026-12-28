// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Collection } from "@/types";
import { CollectionTree } from "./CollectionTree";
import { ancestorIds } from "./collectionTreeState";

const make = (id: string, parentId: string | null) => ({ id, name: id, parentId, color: "blue", documentCount: 2 }) as Collection;
const collections = [make("science", null), make("space", "science"), make("mars", "space"), make("fiction", null)];

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const render = (path = "/") =>
  act(() =>
    root.render(
      <MemoryRouter key={path} initialEntries={[path]}>
        <CollectionTree collections={collections} />
      </MemoryRouter>,
    ),
  );
const links = () => [...host.querySelectorAll("a")].map((a) => a.getAttribute("href"));
const button = (name: string) => host.querySelector<HTMLButtonElement>(`[aria-label="${name}"]`)!;

it("expands without a button nested in the link, and remembers what was open", () => {
  render();
  expect(links()).toEqual(["/collections/science", "/collections/fiction"]);
  expect(host.querySelector("a button")).toBeNull();
  act(() => button("Expand science").click());
  expect(links()).toContain("/collections/space");
  expect(button("Collapse science").getAttribute("aria-expanded")).toBe("true");

  act(() => root.unmount());
  root = createRoot(host);
  render();
  expect(links()).toContain("/collections/space");
});

it("reveals the current collection but still lets its parent be closed", () => {
  render("/collections/mars");
  expect(links()).toContain("/collections/mars");
  act(() => button("Collapse science").click());
  expect(links()).not.toContain("/collections/mars");
});

it("stops at a broken parent loop", () => {
  expect(
    ancestorIds(
      [
        { id: "a", parentId: "b" },
        { id: "b", parentId: "a" },
      ],
      "a",
    ),
  ).toEqual(["b", "a"]);
});
