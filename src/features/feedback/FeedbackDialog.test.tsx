// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const openUrl = vi.fn();
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: (url: string) => openUrl(url) }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
vi.mock("./feedback", () => ({
  FEEDBACK_EMAIL: "feedback@example.com",
  collectDiagnostics: vi.fn().mockResolvedValue({ version: "1.0.0" }),
  formatDiagnostics: () => "Version: 1.0.0",
  buildMailto: ({ message }: { message: string }) => ({
    url: "mailto:feedback@example.com?body=" + encodeURIComponent(message),
    subject: "BookShelf",
    body: message,
    fullText: "BookShelf\n\n" + message,
    truncated: false,
  }),
}));

import { TooltipProvider } from "@/components/ui";
import { FeedbackDialog, openFeedback } from "./FeedbackDialog";
import { closeFeedback, EMPTY_FEEDBACK_DRAFT, useFeedback } from "./store";

let host: HTMLElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  openUrl.mockReset();
  useFeedback.setState({ open: false, draft: EMPTY_FEEDBACK_DRAFT });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  act(() =>
    root.render(
      <TooltipProvider>
        <FeedbackDialog />
      </TooltipProvider>,
    ),
  );
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const button = (name: string) => [...document.querySelectorAll("button")].find((b) => b.textContent === name) as HTMLButtonElement;
const type = (text: string) => {
  const area = document.querySelector<HTMLTextAreaElement>('[aria-label="Feedback message"]')!;
  const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  act(() => {
    set.call(area, text);
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

it("keeps Open email disabled until there is a message", async () => {
  await act(async () => openFeedback());
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  expect(button("Open email").disabled).toBe(true);
  type("   ");
  expect(button("Open email").disabled).toBe(true);
  type("Hello");
  expect(button("Open email").disabled).toBe(false);
});

it("opens the email app and closes", async () => {
  await act(async () => openFeedback());
  type("Hello");
  openUrl.mockResolvedValue(undefined);
  await act(async () => button("Open email").click());
  expect(openUrl).toHaveBeenCalledWith("mailto:feedback@example.com?body=Hello");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("stays open when the email app cannot be opened", async () => {
  await act(async () => openFeedback());
  type("Hello");
  openUrl.mockRejectedValue(new Error("no handler"));
  await act(async () => button("Open email").click());
  expect(openUrl).toHaveBeenCalledOnce();
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
});

const text = () => document.querySelector<HTMLTextAreaElement>('[aria-label="Feedback message"]')?.value;

it("keeps the draft when the window is closed and reopened", async () => {
  await act(async () => openFeedback());
  type("Half written");
  await act(async () => closeFeedback());
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await act(async () => openFeedback());
  expect(text()).toBe("Half written");
});

it("clears the draft after the email app opens", async () => {
  await act(async () => openFeedback());
  type("Hello");
  openUrl.mockResolvedValue(undefined);
  await act(async () => button("Open email").click());
  await act(async () => openFeedback());
  expect(text()).toBe("");
});

it("shows a prefilled message", async () => {
  await act(async () => openFeedback({ message: "x" }));
  expect(text()).toBe("x");
});

it("opens the email app with Ctrl+Enter", async () => {
  await act(async () => openFeedback());
  type("Hello");
  openUrl.mockResolvedValue(undefined);
  const area = document.querySelector<HTMLTextAreaElement>('[aria-label="Feedback message"]')!;
  await act(async () => {
    area.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }));
  });
  expect(openUrl).toHaveBeenCalledWith("mailto:feedback@example.com?body=Hello");
});
