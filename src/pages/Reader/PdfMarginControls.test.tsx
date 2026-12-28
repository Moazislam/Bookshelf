// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useReader, type ReaderEngine } from "@/features/reading/store";
import { api } from "@/services/api";
import { useSettings } from "@/stores/settings";
import type { Document } from "@/types";
import { PdfMarginControls } from "./PdfMarginControls";

const book = { id: "scan-book", format: "pdf", contentHash: "original" } as Document;
const otherBook = { id: "other-book", format: "pdf" } as Document;
const originalTrims = { [book.id]: 4, [otherBook.id]: 8 };

function pendingScan() {
  let resolve!: (margin: number) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<number>((accept, fail) => {
    resolve = accept;
    reject = fail;
  });
  const detect = vi.fn<NonNullable<ReaderEngine["detectMargin"]>>(() => promise);
  return { promise, resolve, reject, detect };
}

describe("PDF margin controls", () => {
  let container: HTMLDivElement;
  let root: Root | undefined;
  const readTrims = () => useSettings.getState().values["reading.sideTrim"];
  const button = () => container.querySelector("button")!;
  const slider = () => container.querySelector("input")!;
  const status = () => container.querySelector('[role="status"]')!.textContent;
  const progress = () => container.querySelector('[role="progressbar"]');

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.spyOn(api, "getDocument").mockResolvedValue(book);
    vi.spyOn(api, "setSetting").mockResolvedValue(undefined);
    useSettings.setState(({ values }) => ({ values: { ...values, "reading.sideTrim": originalTrims } }));
    useReader.getState().reset(book);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root?.unmount());
    container.remove();
    useReader.getState().reset(null);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function render(detectMargin: ReaderEngine["detectMargin"]) {
    const engine = { detectMargin, goTo() {}, goToHighlight() {}, next() {}, prev() {}, bookmarkTarget: () => null };
    useReader.getState().set({ engine });
    act(() => root!.render(<PdfMarginControls bookId={book.id} />));
    return engine;
  }

  it("reports page progress and merges the completed result with the latest settings", async () => {
    const scan = pendingScan();
    const engine = render(scan.detect);
    act(() => button().click());
    const report = scan.detect.mock.calls[0][1];
    act(() => report(7, 24));

    expect(button().textContent).toBe("Cancel");
    expect(progress()?.getAttribute("aria-valuetext")).toBe("Scanned 7 of 24 pages");
    expect(progress()?.getAttribute("aria-valuenow")).toBe("7");
    expect(slider().value).toBe("4");
    expect(api.setSetting).not.toHaveBeenCalled();

    await act(async () => {
      useReader.getState().set({ engine: { ...engine } });
      useSettings.setState(({ values }) => ({ values: { ...values, "reading.sideTrim": { ...originalTrims, [otherBook.id]: 11 } } }));
      scan.resolve(6);
    });

    expect(readTrims()).toEqual({ [book.id]: 6, [otherBook.id]: 11 });
    expect(api.setSetting).toHaveBeenCalledExactlyOnceWith("reading.sideTrim", readTrims());
    expect(button().textContent).toBe("Detect margins");
    expect(status()).toBe("Margins trimmed to 6%.");
    expect(progress()).toBeNull();
  });

  it("cancels from the focused action and ignores a canceled scan after a retry", async () => {
    const scan = pendingScan();
    const retry = pendingScan();
    scan.detect.mockImplementationOnce(() => scan.promise).mockImplementationOnce(() => retry.promise);
    render(scan.detect);
    const action = button();
    action.focus();
    act(() => action.click());
    const [signal, report] = scan.detect.mock.calls[0];
    act(() => action.click());

    expect(signal.aborted).toBe(true);
    expect(document.activeElement).toBe(action);
    expect(status()).toBe("Margin scan canceled.");
    expect(readTrims()).toEqual(originalTrims);

    act(() => action.click());
    await act(async () => {
      report(24, 24);
      scan.resolve(20);
    });
    expect(progress()?.getAttribute("aria-valuenow")).toBeNull();
    expect(api.setSetting).not.toHaveBeenCalled();

    await act(async () => retry.resolve(0));
    expect(readTrims()).toEqual({ ...originalTrims, [book.id]: 0 });
    expect(status()).toBe("No clear margins detected. Adjust the slider manually.");
  });

  it("keeps a manual slider edit when the canceled scan resolves", async () => {
    const scan = pendingScan();
    render(scan.detect);
    act(() => button().click());
    const [signal] = scan.detect.mock.calls[0];

    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(slider(), "13");
      slider().dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(signal.aborted).toBe(true);
    await act(async () => scan.resolve(6));

    expect(readTrims()).toEqual({ ...originalTrims, [book.id]: 13 });
    expect(api.setSetting).toHaveBeenCalledExactlyOnceWith("reading.sideTrim", readTrims());
  });

  it.each(["book navigation", "unmount"])("cancels on %s without saving the late result", async (exit) => {
    const scan = pendingScan();
    render(scan.detect);
    act(() => button().click());
    const [signal] = scan.detect.mock.calls[0];

    act(() => {
      if (exit === "book navigation") useReader.getState().reset(otherBook);
      else {
        root!.unmount();
        root = undefined;
      }
    });

    expect(signal.aborted).toBe(true);
    await act(async () => scan.resolve(6));
    expect(readTrims()).toEqual(originalTrims);
    expect(api.setSetting).not.toHaveBeenCalled();
  });

  it("discards the scan if the document was relinked to different content", async () => {
    const scan = pendingScan();
    render(scan.detect);
    act(() => button().click());
    vi.mocked(api.getDocument).mockResolvedValue({ ...book, contentHash: "replacement" });
    await act(async () => scan.resolve(15));
    expect(status()).toContain("The PDF changed");
    expect(readTrims()).toEqual(originalTrims);
    expect(api.setSetting).not.toHaveBeenCalled();
  });

  it("shows a retryable failure without saving partial progress", async () => {
    const scan = pendingScan();
    render(scan.detect);
    act(() => button().click());
    act(() => scan.detect.mock.calls[0][1](7, 24));
    await act(async () => scan.reject(new Error("render failed")));

    expect(status()).toBe("Could not detect margins. Try again or adjust the slider.");
    expect(button().textContent).toBe("Detect margins");
    expect(button().disabled).toBe(false);
    expect(progress()).toBeNull();
    expect(readTrims()).toEqual(originalTrims);
    expect(api.setSetting).not.toHaveBeenCalled();
  });
});
