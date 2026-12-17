// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "@/services/api";
import type { Document } from "@/types";
import { useReader } from "./store";
import { watchPositionOnExit } from "./position";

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
  vi.spyOn(api, "saveReadingPosition").mockResolvedValue(undefined);
  useReader.setState({ doc: book, location: position(2) });
  stop = watchPositionOnExit(book.id);
});

afterEach(() => {
  stop();
  useReader.getState().reset(null);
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

it("still saves if the page can be resumed", async () => {
  unload();
  await nextTask();
  expect(api.saveReadingPosition).toHaveBeenCalledOnce();
  discard(true);
  hide();
  await vi.waitFor(() => expect(api.saveReadingPosition).toHaveBeenCalledTimes(2));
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
    new Promise<void>((resolve) => {
      finish = resolve;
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
