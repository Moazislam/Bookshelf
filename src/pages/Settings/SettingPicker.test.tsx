// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SettingPicker } from "./SettingPicker";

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
  await act(async () => root.render(
    <SettingPicker sectionNav title="Settings section" value="appearance" onChange={change}
      options={[{ id: "appearance", label: "Appearance" }, { id: "reading", label: "Reading" }]} />,
  ));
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

it("retains numeric PDF zoom values in the desktop select", () => {
  media.matches = false;
  const change = vi.fn();
  act(() => root.render(
    <SettingPicker title="Default zoom" value="fit-width" onChange={change}
      options={[{ id: "fit-width", label: "Fit width" }, { id: 1.25, label: "125%" }]} />,
  ));
  const select = host.querySelector("select")!;
  select.value = "1.25";
  act(() => select.dispatchEvent(new Event("change", { bubbles: true })));
  expect(change).toHaveBeenCalledWith(1.25);
});
