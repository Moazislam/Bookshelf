import type { Document } from "@/types";

/** Finished, abandoned and missing books keep their stored place but aren't shown. Remote-only books can be queued. */
export const canQueue = (doc: Document) => (doc.remoteOnly || !doc.missing) && ["unread", "on_hold", "reading"].includes(doc.status);

/** The first book to read in the queue, leaving out the one just finished. */
export function nextInQueue(order: string[], docs: Document[], finishedId: string) {
  const byId = new Map(docs.map((doc) => [doc.id, doc]));
  return order.flatMap((id) => byId.get(id) ?? []).find((doc) => doc.id !== finishedId && canQueue(doc));
}

/** Drop queued IDs for books that no longer exist in the library. */
export function pruneQueue(order: string[], known: ReadonlySet<string>) {
  return order.filter((id) => known.has(id));
}

/**
 * Move a visible book to a new visible index. Books hidden from the queue for now,
 * such as a missing file or a finished book, keep their stored place.
 */
export function moveInQueue(order: string[], visible: ReadonlySet<string>, id: string, index: number, known: ReadonlySet<string>) {
  const shown = order.filter((key) => visible.has(key) && key !== id);
  shown.splice(Math.max(0, Math.min(index, shown.length)), 0, id);
  let next = 0;
  return pruneQueue(order, known).map((key) => (visible.has(key) ? shown[next++] : key));
}

/** Put a removed book back where it was, after any other changes made to the queue since. */
export function restoreInQueue(order: string[], id: string, index: number) {
  if (order.includes(id)) return order;
  const next = [...order];
  next.splice(Math.max(0, Math.min(index, next.length)), 0, id);
  return next;
}
