import type { Collection } from "@/types";

const KEY = "bookshelf.openCollections";

/** Parents of a collection, nearest first. */
export function ancestorIds(collections: Pick<Collection, "id" | "parentId">[], id: string | undefined) {
  const parents = new Map(collections.map((c) => [c.id, c.parentId]));
  const out: string[] = [];
  let parent = id === undefined ? null : parents.get(id);
  while (parent && !out.includes(parent)) {
    out.push(parent);
    parent = parents.get(parent);
  }
  return out;
}

export function readOpenCollections(): Set<string> {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return new Set(Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

/** Save what is open, dropping collections that were deleted. */
export function writeOpenCollections(open: ReadonlySet<string>, collections: Pick<Collection, "id">[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(collections.filter((c) => open.has(c.id)).map((c) => c.id)));
  } catch {
    // The tree still works for this session when storage is full or disabled.
  }
}
