// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import { lockInterfaceZoom } from "./interfaceZoom";

beforeEach(() => lockInterfaceZoom(window));

const key = (value: string, modifiers: KeyboardEventInit) =>
  new KeyboardEvent("keydown", { key: value, bubbles: true, cancelable: true, ...modifiers });

it("blocks WebView shortcuts without consuming the reader shortcut", () => {
  const reader = vi.fn();
  window.addEventListener("keydown", reader);
  try {
    for (const value of ["+", "=", "-", "0"]) {
      expect(window.dispatchEvent(key(value, { ctrlKey: true }))).toBe(false);
      expect(window.dispatchEvent(key(value, { metaKey: true }))).toBe(false);
    }
    expect(reader).toHaveBeenCalledTimes(8);
  } finally {
    window.removeEventListener("keydown", reader);
  }
});

it("leaves typing, AltGr, ordinary shortcuts, scrolling and touch input available", () => {
  expect(document.documentElement.style.touchAction).toBe("pan-x pan-y");
  expect(window.dispatchEvent(key("+", {}))).toBe(true);
  expect(window.dispatchEvent(key("=", { ctrlKey: true, altKey: true }))).toBe(true);
  expect(window.dispatchEvent(key("f", { ctrlKey: true }))).toBe(true);
  expect(window.dispatchEvent(new WheelEvent("wheel", { cancelable: true }))).toBe(true);
  expect(window.dispatchEvent(new Event("touchmove", { cancelable: true }))).toBe(true);
});

it("lets a PDF process pinch and wheel events before canceling page magnification", () => {
  const page = document.createElement("div");
  document.body.append(page);
  try {
    for (const event of [
      new WheelEvent("wheel", { ctrlKey: true, bubbles: true, cancelable: true }),
      new Event("gesturestart", { bubbles: true, cancelable: true }),
    ]) {
      const reader = vi.fn((e: Event) => expect(e.defaultPrevented).toBe(false));
      page.addEventListener(event.type, reader);
      expect(page.dispatchEvent(event)).toBe(false);
      expect(reader).toHaveBeenCalledOnce();
    }
  } finally {
    page.remove();
  }
});

it("guards portalled controls even when a popup stops propagation", () => {
  const popup = document.createElement("div");
  popup.setAttribute("role", "dialog");
  const field = document.createElement("input");
  popup.append(field);
  document.body.append(popup);
  try {
    const init = { bubbles: true, cancelable: true };
    for (const type of ["wheel", "keydown", "gesturechange", "touchstart"]) {
      popup.addEventListener(type, (event) => event.stopPropagation());
    }
    const touch = (count: number) => Object.assign(new Event("touchstart", init), { touches: Array(count) });
    expect(field.dispatchEvent(key("+", { ctrlKey: true }))).toBe(false);
    expect(field.dispatchEvent(new WheelEvent("wheel", { ...init, ctrlKey: true }))).toBe(false);
    expect(field.dispatchEvent(new Event("gesturechange", init))).toBe(false);
    expect(field.dispatchEvent(touch(2))).toBe(false);
    expect(field.dispatchEvent(touch(1))).toBe(true);
    expect(field.dispatchEvent(new WheelEvent("wheel", init))).toBe(true);
  } finally {
    popup.remove();
  }
});
