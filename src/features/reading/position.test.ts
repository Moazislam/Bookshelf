// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/services/api";
import type { Document } from "@/types";
import { useReader } from "./store";
import {
  clearReadingPosition,
  endPositionSettling,
  flushReadingPosition,
  scheduleReadingPosition,
  setLoadedReadingPosition,
  watchPositionOnExit,
} from "./position";

const book = { id: "book" } as Document;
const position = (page: number) => ({ locator: `page:${page}`, progress: page / 10, label: String(page) });
let stop: () => void;
// A successful native save settles between lifecycle tasks.
const nextTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const hide = () => document.dispatchEvent(new Event("visibilitychange"));
const unload = () => window.dispatchEvent(new Event("beforeunload"));
const discard = (persisted = false) => window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted }));

beforeEach(() => {
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  vi.spyOn(api, "saveReadingPosition").mockResolvedValue(false);
  useReader.setState({ doc: book, location: position(2) });
  stop = watchPositionOnExit(book.id);
});

afterEach(() => {
  stop();
  scheduleReadingPosition.cancel();
  clearReadingPosition();
  useReader.getState().reset(null);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("does not resend a saved position after Android discards the WebView", async () => {
  unload();
  await nextTask();
  expect(api.saveReadingPosition).toHaveBeenCalledOnce();
  discard();
  hide();
  await nextTask();
  expect(api.saveReadingPosition).toHaveBeenCalledOnce();
});

it("saves ordinary background transitions and removes the listeners on exit", async () => {
  hide();
  expect(api.saveReadingPosition).toHaveBeenCalledWith(book.id, "page:2", 0.2);
  await nextTask();
  stop();
  hide();
  unload();
  expect(api.saveReadingPosition).toHaveBeenCalledOnce();
});

it("does not rewrite an unchanged position when the page can be resumed, but saves a later move", async () => {
  unload();
  await nextTask();
  expect(api.saveReadingPosition).toHaveBeenCalledOnce();
  discard(true);
  hide();
  await nextTask();
  expect(api.saveReadingPosition).toHaveBeenCalledOnce();
  useReader.setState({ location: position(3) });
  hide();
  await vi.waitFor(() => expect(api.saveReadingPosition).toHaveBeenCalledTimes(2));
  expect(api.saveReadingPosition).toHaveBeenLastCalledWith(book.id, "page:3", 0.3);
});

it("does not write a location that is unchanged since it was loaded", async () => {
  setLoadedReadingPosition(book.id, "page:2");
  scheduleReadingPosition(book.id, "page:2", 0.2);
  hide();
  unload();
  await flushReadingPosition(book.id);
  await nextTask();
  expect(api.saveReadingPosition).not.toHaveBeenCalled();

  // Moving to a new page saves once, and hiding again without moving does not rewrite it.
  endPositionSettling();
  useReader.setState({ location: position(5) });
  await flushReadingPosition(book.id);
  await nextTask();
  expect(api.saveReadingPosition).toHaveBeenCalledTimes(1);
  expect(api.saveReadingPosition).toHaveBeenCalledWith(book.id, "page:5", 0.5);

  hide();
  await flushReadingPosition(book.id);
  await nextTask();
  expect(api.saveReadingPosition).toHaveBeenCalledTimes(1);
});

it("still marks a book finished when it opened partway through and was read to the end", async () => {
  setLoadedReadingPosition(book.id, "page:5");
  scheduleReadingPosition(book.id, "page:5", 0.5);
  expect(api.saveReadingPosition).not.toHaveBeenCalled();

  endPositionSettling();
  vi.mocked(api.saveReadingPosition).mockResolvedValueOnce(true);
  useReader.setState({ location: position(10) });
  await flushReadingPosition(book.id);
  await nextTask();
  expect(useReader.getState().finished).toBe(true);
});

it("retries a rejected save even when the position did not change", async () => {
  vi.mocked(api.saveReadingPosition).mockRejectedValueOnce(new Error("busy"));
  unload();
  await nextTask();
  expect(api.saveReadingPosition).toHaveBeenCalledOnce();
  discard();
  hide();
  await vi.waitFor(() => expect(api.saveReadingPosition).toHaveBeenCalledTimes(2));
});

it("persists a newer page even if the previous one was already saved", async () => {
  unload();
  await nextTask();
  expect(api.saveReadingPosition).toHaveBeenCalledOnce();
  useReader.setState({ location: position(3) });
  discard();
  hide();
  await vi.waitFor(() => expect(api.saveReadingPosition).toHaveBeenLastCalledWith(book.id, "page:3", 0.3));
});

it("still saves a hidden book when no beforeunload arrived", async () => {
  discard();
  hide();
  await nextTask();
  expect(api.saveReadingPosition).toHaveBeenCalledWith(book.id, "page:2", 0.2);
});

it("queues a later turn while the first save is pending", async () => {
  let finish!: () => void;
  vi.mocked(api.saveReadingPosition).mockReturnValueOnce(
    new Promise<boolean>((resolve) => {
      finish = () => resolve(false);
    }),
  );
  unload();
  useReader.setState({ location: position(4) });
  discard();
  hide();
  expect(api.saveReadingPosition).toHaveBeenCalledOnce();
  finish();
  await nextTask();
  expect(api.saveReadingPosition).toHaveBeenLastCalledWith(book.id, "page:4", 0.4);
});

it("notes a finish only for the open book, once it has been read to its end", async () => {
  const finish = async (from: number) => {
    clearReadingPosition(book.id);
    vi.mocked(api.saveReadingPosition).mockResolvedValueOnce(true);
    scheduleReadingPosition(book.id, "page", from);
    useReader.setState({ location: position(10) });
    await flushReadingPosition(book.id);
    await nextTask();
    return useReader.getState().finished;
  };
  // A page that fits on the screen is at its end as soon as it opens.
  expect(await finish(1)).toBe(false);
  expect(await finish(0.9)).toBe(true);

  // A finish that is saved while leaving must not appear in the next book.
  clearReadingPosition(book.id);
  scheduleReadingPosition(book.id, "page:9", 0.9);
  useReader.setState({ location: position(10), finished: false });
  vi.mocked(api.saveReadingPosition).mockResolvedValueOnce(true);
  const leaving = flushReadingPosition(book.id);
  useReader.getState().reset({ id: "other" } as Document);
  await leaving;
  await nextTask();
  expect(useReader.getState().finished).toBe(false);
});

it("treats the first reported locator after opening as the baseline even when its text differs from the saved locator", async () => {
  setLoadedReadingPosition(book.id, "epubcfi(/6/2)");
  useReader.setState({ location: { locator: "epubcfi(/6/2!/4/2)", progress: 0.2, label: "2" } });
  scheduleReadingPosition(book.id, "epubcfi(/6/2!/4/2)", 0.2);
  hide();
  await flushReadingPosition(book.id);
  await nextTask();
  expect(api.saveReadingPosition).not.toHaveBeenCalled();

  // Turning to another page saves.
  endPositionSettling();
  useReader.setState({ location: { locator: "epubcfi(/6/2!/4/4)", progress: 0.3, label: "3" } });
  scheduleReadingPosition(book.id, "epubcfi(/6/2!/4/4)", 0.3);
  await flushReadingPosition(book.id);
  await nextTask();
  expect(api.saveReadingPosition).toHaveBeenCalledTimes(1);
  expect(api.saveReadingPosition).toHaveBeenLastCalledWith(book.id, "epubcfi(/6/2!/4/4)", 0.3);

  // Returning to the first place saves too.
  useReader.setState({ location: { locator: "epubcfi(/6/2!/4/2)", progress: 0.2, label: "2" } });
  scheduleReadingPosition(book.id, "epubcfi(/6/2!/4/2)", 0.2);
  await flushReadingPosition(book.id);
  await nextTask();
  expect(api.saveReadingPosition).toHaveBeenCalledTimes(2);
  expect(api.saveReadingPosition).toHaveBeenLastCalledWith(book.id, "epubcfi(/6/2!/4/2)", 0.2);
});

it("saves immediately when opened at a route locator or highlight, and adopts a new baseline after Go", async () => {
  setLoadedReadingPosition(book.id, "page:1", { adoptFirst: false });
  useReader.setState({ location: position(5) });
  scheduleReadingPosition(book.id, "page:5", 0.5);
  await flushReadingPosition(book.id);
  await nextTask();
  expect(api.saveReadingPosition).toHaveBeenCalledTimes(1);
  expect(api.saveReadingPosition).toHaveBeenLastCalledWith(book.id, "page:5", 0.5);

  // After "Go" in PositionSyncBar, the first reported locator becomes the baseline without writing.
  setLoadedReadingPosition(book.id, "page:8");
  useReader.setState({ location: { locator: "page:8-offset", progress: 0.8, label: "8" } });
  scheduleReadingPosition(book.id, "page:8-offset", 0.8);
  await flushReadingPosition(book.id);
  await nextTask();
  expect(api.saveReadingPosition).toHaveBeenCalledTimes(1);

  // A real move afterwards saves.
  endPositionSettling();
  useReader.setState({ location: position(9) });
  scheduleReadingPosition(book.id, "page:9", 0.9);
  await flushReadingPosition(book.id);
  await nextTask();
  expect(api.saveReadingPosition).toHaveBeenCalledTimes(2);
  expect(api.saveReadingPosition).toHaveBeenLastCalledWith(book.id, "page:9", 0.9);
});

it("saves a return to the initial page even if the move away is still in flight", async () => {
  let finishMoveAway!: () => void;
  vi.mocked(api.saveReadingPosition).mockReturnValueOnce(
    new Promise<boolean>((resolve) => {
      finishMoveAway = () => resolve(false);
    }),
  );

  setLoadedReadingPosition(book.id, null);
  scheduleReadingPosition(book.id, "page:1", 0.1);
  endPositionSettling();

  useReader.setState({ location: position(2) });
  const firstFlush = flushReadingPosition(book.id);
  expect(api.saveReadingPosition).toHaveBeenCalledWith(book.id, "page:2", 0.2);

  useReader.setState({ location: position(1) });
  const returnFlush = flushReadingPosition(book.id);
  finishMoveAway();
  await Promise.all([firstFlush, returnFlush]);

  expect(api.saveReadingPosition).toHaveBeenCalledTimes(2);
  expect(api.saveReadingPosition).toHaveBeenLastCalledWith(book.id, "page:1", 0.1);
});

describe("opening settling and PDF rounding", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("writes nothing for multiple reports while opening and uses the last report as baseline", async () => {
    setLoadedReadingPosition(book.id, "7@0.325");
    scheduleReadingPosition(book.id, "1@0.000", 0);
    await vi.advanceTimersByTimeAsync(200);
    scheduleReadingPosition(book.id, "7@0.326", 0.7);

    // Wait past both the 1500 ms settling window and the 800 ms debounce.
    await vi.advanceTimersByTimeAsync(2500);
    expect(api.saveReadingPosition).not.toHaveBeenCalled();

    // Reporting the settled baseline again writes nothing.
    scheduleReadingPosition(book.id, "7@0.326", 0.7);
    await vi.advanceTimersByTimeAsync(1000);
    expect(api.saveReadingPosition).not.toHaveBeenCalled();

    // Moving to a new place writes, and returning to the first reported place writes too.
    scheduleReadingPosition(book.id, "8@0.000", 0.8);
    await vi.advanceTimersByTimeAsync(800);
    expect(api.saveReadingPosition).toHaveBeenCalledTimes(1);
    expect(api.saveReadingPosition).toHaveBeenLastCalledWith(book.id, "8@0.000", 0.8);

    scheduleReadingPosition(book.id, "1@0.000", 0);
    await vi.advanceTimersByTimeAsync(800);
    expect(api.saveReadingPosition).toHaveBeenCalledTimes(2);
    expect(api.saveReadingPosition).toHaveBeenLastCalledWith(book.id, "1@0.000", 0);
  });

  it("ends settling on real window input or endPositionSettling so the following report writes", async () => {
    const triggers = [
      () => window.dispatchEvent(new Event("pointerdown")),
      () => window.dispatchEvent(new Event("touchstart")),
      () => window.dispatchEvent(new Event("wheel")),
      () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" })),
      () => endPositionSettling(),
    ];

    for (const [index, trigger] of triggers.entries()) {
      vi.mocked(api.saveReadingPosition).mockClear();
      setLoadedReadingPosition(book.id, "7@0.325");
      scheduleReadingPosition(book.id, "1@0.000", 0);
      scheduleReadingPosition(book.id, "7@0.325", 0.7);

      trigger();
      const next = `${index + 8}@0.000`;
      scheduleReadingPosition(book.id, next, 0.8);
      await vi.advanceTimersByTimeAsync(800);

      expect(api.saveReadingPosition).toHaveBeenCalledTimes(1);
      expect(api.saveReadingPosition).toHaveBeenLastCalledWith(book.id, next, 0.8);
    }
  });

  it("does not end by time before the first report, and ends 1500 ms after the first report", async () => {
    setLoadedReadingPosition(book.id, "7@0.325");
    await vi.advanceTimersByTimeAsync(5000);

    // First report starts the 1500 ms timer.
    scheduleReadingPosition(book.id, "1@0.000", 0);
    await vi.advanceTimersByTimeAsync(1000);
    // Second report replaces the baseline without resetting the timer.
    scheduleReadingPosition(book.id, "7@0.325", 0.7);

    await vi.advanceTimersByTimeAsync(499);
    // Still 1 ms inside settling: a report replaces baseline without writing.
    scheduleReadingPosition(book.id, "7@0.500", 0.75);
    await vi.advanceTimersByTimeAsync(1);
    // 1500 ms have now passed since the first report, so settling has ended.
    await vi.advanceTimersByTimeAsync(1000);
    expect(api.saveReadingPosition).not.toHaveBeenCalled();

    // A report after the time limit saves against the last baseline ("7@0.500").
    scheduleReadingPosition(book.id, "8@0.000", 0.8);
    await vi.advanceTimersByTimeAsync(800);
    expect(api.saveReadingPosition).toHaveBeenCalledTimes(1);
    expect(api.saveReadingPosition).toHaveBeenLastCalledWith(book.id, "8@0.000", 0.8);
  });

  it("does not end settling on input before the first report", async () => {
    setLoadedReadingPosition(book.id, "7@0.325");
    window.dispatchEvent(new Event("pointerdown"));
    window.dispatchEvent(new Event("touchstart"));
    window.dispatchEvent(new Event("wheel"));
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
    endPositionSettling();

    // First report is still adopted as baseline and keeps settling active.
    scheduleReadingPosition(book.id, "1@0.000", 0);
    await vi.advanceTimersByTimeAsync(200);
    scheduleReadingPosition(book.id, "7@0.325", 0.7);
    await vi.advanceTimersByTimeAsync(200);
    expect(api.saveReadingPosition).not.toHaveBeenCalled();

    // Listeners remain attached so real input after the first report ends settling.
    window.dispatchEvent(new Event("pointerdown"));
    scheduleReadingPosition(book.id, "8@0.000", 0.8);
    await vi.advanceTimersByTimeAsync(800);
    expect(api.saveReadingPosition).toHaveBeenCalledTimes(1);
    expect(api.saveReadingPosition).toHaveBeenLastCalledWith(book.id, "8@0.000", 0.8);
  });

  it("writes nothing when flushing or closing during settling and removes listeners in clearReadingPosition", async () => {
    const addSpy = vi.spyOn(window, "addEventListener");
    const removeSpy = vi.spyOn(window, "removeEventListener");

    setLoadedReadingPosition(book.id, "7@0.325");
    useReader.setState({ location: { locator: "1@0.000", progress: 0, label: "1" } });
    await flushReadingPosition(book.id);
    expect(api.saveReadingPosition).not.toHaveBeenCalled();

    scheduleReadingPosition(book.id, "1@0.000", 0);
    useReader.setState({ location: { locator: "7@0.325", progress: 0.7, label: "7" } });
    scheduleReadingPosition(book.id, "7@0.325", 0.7);
    hide();
    unload();
    await flushReadingPosition(book.id);
    expect(api.saveReadingPosition).not.toHaveBeenCalled();

    clearReadingPosition(book.id);
    await vi.advanceTimersByTimeAsync(3000);
    expect(api.saveReadingPosition).not.toHaveBeenCalled();

    const added = addSpy.mock.calls.filter(([type]) => ["pointerdown", "touchstart", "wheel", "keydown"].includes(type));
    const removed = removeSpy.mock.calls.filter(([type]) => ["pointerdown", "touchstart", "wheel", "keydown"].includes(type));
    expect(added).toHaveLength(4);
    expect(removed).toHaveLength(4);
  });

  it("cleans up listeners and timer when switching books", async () => {
    const addSpy = vi.spyOn(window, "addEventListener");
    const removeSpy = vi.spyOn(window, "removeEventListener");

    setLoadedReadingPosition(book.id, "5@0.500");
    scheduleReadingPosition(book.id, "1@0.000", 0);
    await vi.advanceTimersByTimeAsync(1000);

    // Switch to another book before the first book's settling timer expires.
    const otherId = "other-book";
    setLoadedReadingPosition(otherId, "2@0.200");

    const removedAfterSwitch = removeSpy.mock.calls.filter(([type]) => ["pointerdown", "touchstart", "wheel", "keydown"].includes(type));
    expect(removedAfterSwitch).toHaveLength(4);

    // Advancing past the first book's remaining 500 ms must not end the new book's settling.
    await vi.advanceTimersByTimeAsync(2000);
    scheduleReadingPosition(otherId, "1@0.000", 0);
    await vi.advanceTimersByTimeAsync(300);
    scheduleReadingPosition(otherId, "2@0.200", 0.2);
    await vi.advanceTimersByTimeAsync(2500);
    expect(api.saveReadingPosition).not.toHaveBeenCalled();

    const added = addSpy.mock.calls.filter(([type]) => ["pointerdown", "touchstart", "wheel", "keydown"].includes(type));
    const removed = removeSpy.mock.calls.filter(([type]) => ["pointerdown", "touchstart", "wheel", "keydown"].includes(type));
    expect(added).toHaveLength(8);
    expect(removed).toHaveLength(8);
  });

  it("treats PDF locators within 0.002 on the same page as unchanged, but writes larger or cross-page moves and other formats", async () => {
    setLoadedReadingPosition(book.id, "7@0.325");
    scheduleReadingPosition(book.id, "7@0.325", 0.7);
    endPositionSettling();

    // Same page within +/-0.002 (including the exact boundary) is not written.
    for (const near of ["7@0.326", "7@0.327", "7@0.323"]) {
      useReader.setState({ location: { locator: near, progress: 0.7, label: "7" } });
      scheduleReadingPosition(book.id, near, 0.7);
      await vi.advanceTimersByTimeAsync(800);
      await flushReadingPosition(book.id);
    }
    expect(api.saveReadingPosition).not.toHaveBeenCalled();

    // A difference greater than 0.002 on the same page is written.
    scheduleReadingPosition(book.id, "7@0.328", 0.71);
    await vi.advanceTimersByTimeAsync(800);
    expect(api.saveReadingPosition).toHaveBeenCalledTimes(1);
    expect(api.saveReadingPosition).toHaveBeenLastCalledWith(book.id, "7@0.328", 0.71);

    // Different page with the same fraction is written.
    scheduleReadingPosition(book.id, "8@0.328", 0.81);
    await vi.advanceTimersByTimeAsync(800);
    expect(api.saveReadingPosition).toHaveBeenCalledTimes(2);
    expect(api.saveReadingPosition).toHaveBeenLastCalledWith(book.id, "8@0.328", 0.81);

    // Different page across a page boundary (0.999 -> 0.000) is written.
    scheduleReadingPosition(book.id, "8@0.999", 0.89);
    await vi.advanceTimersByTimeAsync(800);
    expect(api.saveReadingPosition).toHaveBeenCalledTimes(3);

    scheduleReadingPosition(book.id, "9@0.000", 0.9);
    await vi.advanceTimersByTimeAsync(800);
    expect(api.saveReadingPosition).toHaveBeenCalledTimes(4);
    expect(api.saveReadingPosition).toHaveBeenLastCalledWith(book.id, "9@0.000", 0.9);

    // Non-PDF locator formats do not apply PDF fraction rounding.
    setLoadedReadingPosition(book.id, "p7@0.325");
    scheduleReadingPosition(book.id, "p7@0.325", 0.7);
    endPositionSettling();
    scheduleReadingPosition(book.id, "p7@0.326", 0.7);
    await vi.advanceTimersByTimeAsync(800);
    expect(api.saveReadingPosition).toHaveBeenCalledTimes(5);
    expect(api.saveReadingPosition).toHaveBeenLastCalledWith(book.id, "p7@0.326", 0.7);

    setLoadedReadingPosition(book.id, "0.325");
    scheduleReadingPosition(book.id, "0.325", 0.325);
    endPositionSettling();
    scheduleReadingPosition(book.id, "0.326", 0.326);
    await vi.advanceTimersByTimeAsync(800);
    expect(api.saveReadingPosition).toHaveBeenCalledTimes(6);
    expect(api.saveReadingPosition).toHaveBeenLastCalledWith(book.id, "0.326", 0.326);
  });
});
