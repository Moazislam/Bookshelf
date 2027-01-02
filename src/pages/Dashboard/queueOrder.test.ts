import { expect, it } from "vitest";
import type { Document } from "@/types";
import { canQueue, moveInQueue, nextInQueue, pruneQueue, restoreInQueue } from "./queueOrder";

const known = new Set(["a", "b", "c", "d"]);

it("reorders visible books without dropping hidden ones", () => {
  // b is hidden (missing file or finished) and must keep its place.
  const visible = new Set(["a", "c", "d"]);
  expect(moveInQueue(["a", "b", "c", "d"], visible, "d", 0, known)).toEqual(["d", "b", "a", "c"]);
  expect(moveInQueue(["a", "b", "c", "d"], visible, "a", 2, known)).toEqual(["c", "b", "d", "a"]);
  expect(moveInQueue(["a", "b", "c", "d"], visible, "c", 1, known)).toEqual(["a", "b", "c", "d"]);
});

it("drops IDs of deleted books", () => {
  expect(pruneQueue(["a", "gone", "b"], known)).toEqual(["a", "b"]);
  expect(moveInQueue(["gone", "a", "c"], new Set(["a", "c"]), "c", 0, known)).toEqual(["c", "a"]);
});

it("starts the first queued book that can be read, never the one just finished", () => {
  const book = (id: string, status: Document["status"], missing = false, remoteOnly = false) =>
    ({ id, status, missing, remoteOnly }) as Document;
  const docs = [book("a", "reading"), book("b", "completed"), book("c", "unread", true), book("d", "on_hold"), book("e", "unread")];
  expect(nextInQueue(["gone", "a", "b", "c", "d", "e"], docs, "a")?.id).toBe("d");
  expect(nextInQueue(["e", "a"], docs, "d")?.id).toBe("e");
  expect(nextInQueue(["a", "b"], docs, "a")).toBeUndefined();
  expect(canQueue(book("r", "unread", true, true))).toBe(true);
  expect(canQueue(book("m", "unread", true, false))).toBe(false);
});

it("restores a removed book to its old place", () => {
  expect(restoreInQueue(["a", "c"], "b", 1)).toEqual(["a", "b", "c"]);
  expect(restoreInQueue(["a"], "b", 5)).toEqual(["a", "b"]);
  expect(restoreInQueue(["a", "b"], "b", 0)).toEqual(["a", "b"]);
});
