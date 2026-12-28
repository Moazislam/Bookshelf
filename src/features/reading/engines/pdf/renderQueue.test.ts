import { expect, it, vi } from "vitest";
import { bitmapPriority, OVERSCAN_PRIORITY, PdfRenderQueue } from "./renderQueue";

it("starts visible first paints before refinements, overscan and thumbnails", async () => {
  const queue = new PdfRenderQueue();
  const order: string[] = [];
  for (const [name, priority] of [
    ["thumbnail", 30],
    ["overscan", OVERSCAN_PRIORITY],
    ["sharp", bitmapPriority(0, true)],
    ["partner", bitmapPriority(10.5, false)],
    ["focal", bitmapPriority(0, false)],
  ] as const) {
    queue.enqueue({}, priority, async () => {
      order.push(name);
    });
  }
  await vi.waitFor(() => expect(order).toEqual(["focal", "partner", "sharp", "overscan", "thumbnail"]));
});

it("keeps a slot free for a promoted page and cancels stale work", async () => {
  const queue = new PdfRenderQueue();
  const started: AbortSignal[] = [];
  const render = (signal: AbortSignal) =>
    new Promise<void>((resolve) => {
      started.push(signal);
      signal.addEventListener("abort", () => resolve(), { once: true });
    });
  const active = queue.enqueue({}, OVERSCAN_PRIORITY, render);
  const stale = queue.enqueue({}, OVERSCAN_PRIORITY, render);
  const promoted = queue.enqueue({}, OVERSCAN_PRIORITY, render);
  await Promise.resolve();
  expect(started).toHaveLength(1);
  stale.cancel();
  promoted.setPriority(0);
  await Promise.resolve();
  expect(started).toHaveLength(2);
  active.cancel();
  expect(started[0].aborted).toBe(true);
  queue.clear();
  expect(started[1].aborted).toBe(true);
  await Promise.resolve();
  expect(started).toHaveLength(2);
});

it("waits for the canceled canvas render to unwind before reusing its key", async () => {
  const queue = new PdfRenderQueue();
  const key = {};
  let finish!: () => void;
  const active = queue.enqueue(
    key,
    10,
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  await Promise.resolve();
  active.cancel();
  const next = vi.fn(async () => {});
  queue.enqueue(key, 0, next);
  await Promise.resolve();
  expect(next).not.toHaveBeenCalled();
  finish();
  await vi.waitFor(() => expect(next).toHaveBeenCalledOnce());
});
