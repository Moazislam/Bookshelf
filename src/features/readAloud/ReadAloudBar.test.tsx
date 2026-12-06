// @vitest-environment jsdom
import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui";
import { ReadAloudBar } from "./ReadAloudBar";

it("keeps playback keys inside the bar and preserves native select keys", () => {
  const voice = { id: "en", name: "English voice", lang: "en-US" };
  const player: ComponentProps<typeof ReadAloudBar>["player"] = {
    open: true,
    start: vi.fn(),
    close: vi.fn(),
    state: { status: "paused", language: "ar-EG", page: { text: "كتاب" }, sentence: null, index: 0 },
    rate: 1,
    preparing: false,
    message: undefined,
    voices: [voice],
    voice,
    missingVoice: true,
    toggle: vi.fn(),
    previous: vi.fn(),
    next: vi.fn(),
    setRate: vi.fn(),
    setVoice: vi.fn(),
  };
  const returnFocus = vi.fn();
  const readerKeyDown = vi.fn();
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const press = (target: EventTarget, key: string) => target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.addEventListener("keydown", readerKeyDown);
  try {
    act(() => root.render(<TooltipProvider><ReadAloudBar player={player} phone={false} returnFocus={returnFocus} /></TooltipProvider>));
    const bar = host.querySelector<HTMLElement>('[role="group"]')!;
    const speed = host.querySelector<HTMLSelectElement>('[aria-label="Speed"]')!;
    const voices = host.querySelector<HTMLSelectElement>('[aria-label="Voice"]')!;
    expect(document.activeElement).toBe(bar);
    expect(host.querySelector('[role="status"]')?.textContent).toBe("No Arabic voice");
    expect(voices.value).toBe(voice.id);
    expect(voices.disabled).toBe(false);
    expect(press(bar, " ")).toBe(false);
    expect(player.toggle).toHaveBeenCalledTimes(1);
    expect(press(speed, "ArrowRight")).toBe(true);
    expect(press(speed, " ")).toBe(true);
    expect(readerKeyDown).not.toHaveBeenCalled();
    expect(press(document.body, " ")).toBe(true);
    expect(readerKeyDown).toHaveBeenCalledTimes(1);
    expect(press(bar, "Escape")).toBe(false);
    expect(player.close).toHaveBeenCalledOnce();
    expect(returnFocus).toHaveBeenCalledOnce();
  } finally {
    act(() => root.unmount());
    host.remove();
    window.removeEventListener("keydown", readerKeyDown);
    vi.unstubAllGlobals();
  }
});
