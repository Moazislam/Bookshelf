import { afterEach, describe, expect, it, vi } from "vitest";
import { flushUndoRemovals, hasUndoRemovals, queueUndoRemoval, waitForUndoRemovals } from "./undoRemoval";

interface ToastOptions {
  action: { label: string; onClick: () => void };
  onDismiss: () => void;
  onAutoClose: () => void;
}

const toast = vi.hoisted(() =>
  Object.assign(vi.fn<(message: string, options: ToastOptions) => string>(), {
    dismiss: vi.fn(),
    error: vi.fn(),
  }),
);
vi.mock("sonner", () => ({ toast }));
vi.mock("@/services/api", () => ({ errorMessage: (e: Error) => e.message }));

function queue(commit = vi.fn(async () => {}), keys?: string[]) {
  const restore = vi.fn();
  const id = `removal-${toast.mock.calls.length + 1}`;
  toast.mockReturnValueOnce(id);
  queueUndoRemoval({ message: "3 books removed", failureMessage: "Could not remove books", keys, commit, restore });
  const [, options] = toast.mock.lastCall!;
  return { id, commit, restore, options };
}

afterEach(async () => {
  await flushUndoRemovals();
  vi.restoreAllMocks();
  toast.mockClear();
  toast.dismiss.mockClear();
  toast.error.mockClear();
});

describe("undo removal", () => {
  it("restores the group and skips deletion when Undo is selected", async () => {
    const { commit, restore, options } = queue();
    expect(options.action.label).toBe("Undo");
    expect(commit).not.toHaveBeenCalled();

    options.action.onClick();
    options.onDismiss();
    await flushUndoRemovals();

    expect(restore).toHaveBeenCalledTimes(1);
    expect(commit).not.toHaveBeenCalled();
  });

  it.each(["onDismiss", "onAutoClose"] as const)("commits exactly once on %s", async (callback) => {
    const { commit, restore, options } = queue();
    options[callback]();
    options.onDismiss();
    options.action.onClick();
    await waitForUndoRemovals();

    expect(commit).toHaveBeenCalledTimes(1);
    expect(restore).not.toHaveBeenCalled();
  });

  it("flushes pending deletions immediately and waits for them to finish", async () => {
    let finish!: () => void;
    const commit = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const first = queue(commit);
    const second = queue();
    const flushed = flushUndoRemovals();

    expect(commit).toHaveBeenCalledTimes(1);
    expect(second.commit).toHaveBeenCalledTimes(1);
    expect(toast.dismiss.mock.calls).toEqual([[first.id], [second.id]]);
    expect(hasUndoRemovals()).toBe(true);

    finish();
    await flushed;
    expect(hasUndoRemovals()).toBe(false);
  });

  it("can finish just the batch that would conflict with a new collection add", async () => {
    const matching = queue(undefined, ["collection:book"]);
    const other = queue(undefined, ["collection:other"]);
    await flushUndoRemovals(["collection:book"]);

    expect(matching.commit).toHaveBeenCalledTimes(1);
    expect(other.commit).not.toHaveBeenCalled();
  });

  it("restores the items when the database write fails", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { restore, options } = queue(
      vi.fn(async () => {
        throw new Error("Database busy");
      }),
    );
    options.onAutoClose();
    await waitForUndoRemovals();

    expect(restore).toHaveBeenCalledTimes(1);
    expect(toast.error).toHaveBeenCalledWith("Could not remove books", { description: "Database busy" });
  });
});
