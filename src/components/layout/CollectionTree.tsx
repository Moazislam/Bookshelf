import { useEffect, useId, useState } from "react";
import { NavLink, useMatch } from "react-router-dom";
import { ChevronDown, Folder, FolderOpen } from "lucide-react";
import { cn, swatch } from "@/utils";
import type { Collection } from "@/types";
import { ancestorIds, readOpenCollections, writeOpenCollections } from "./collectionTreeState";

const INDENT = 14;

/** The sidebar's collections. Remembers what is open and always reveals the current collection. */
export function CollectionTree({ collections }: { collections: Collection[] }) {
  const current = useMatch("/collections/:id")?.params.id;
  const [open, setOpen] = useState(readOpenCollections);
  const [revealed, setRevealed] = useState("");

  // Reveal once per visit, so the reader can still close a parent of the current collection.
  const ancestors = ancestorIds(collections, current);
  const visit = [current, ...ancestors].join("/");
  if (visit !== revealed) {
    setRevealed(visit);
    if (ancestors.some((id) => !open.has(id))) setOpen(new Set([...open, ...ancestors]));
  }

  useEffect(() => writeOpenCollections(open, collections), [open, collections]);

  const toggle = (id: string) => {
    const next = new Set(open);
    if (!next.delete(id)) next.add(id);
    setOpen(next);
  };
  return (
    <Branch
      collections={collections}
      parentId={null}
      depth={0}
      open={open}
      onToggle={toggle}
      nested={collections.some((c) => c.parentId !== null)}
    />
  );
}

function Branch({
  id,
  collections,
  parentId,
  depth,
  open,
  onToggle,
  nested,
}: {
  id?: string;
  collections: Collection[];
  parentId: string | null;
  depth: number;
  open: ReadonlySet<string>;
  onToggle: (id: string) => void;
  /** Some collection has children, so every row leaves room for the arrow and stays aligned. */
  nested: boolean;
}) {
  const baseId = useId();
  return (
    <ul id={id} className="relative flex flex-col gap-px">
      {depth > 0 && (
        <li
          aria-hidden="true"
          role="presentation"
          className="pointer-events-none absolute inset-y-0 z-10 w-px bg-border-strong"
          style={{ insetInlineStart: depth * INDENT }}
        />
      )}
      {collections
        .filter((c) => c.parentId === parentId)
        .map((c) => {
          const hasKids = collections.some((k) => k.parentId === c.id);
          const isOpen = hasKids && open.has(c.id);
          const FolderIcon = isOpen ? FolderOpen : Folder;
          const childId = `${baseId}-${c.id}`;
          return (
            <li key={c.id}>
              {/* The arrow is a sibling of the link, not inside it, so each is its own control. */}
              <div className="relative">
                <NavLink
                  to={`/collections/${c.id}`}
                  className={({ isActive }) =>
                    cn(
                      "flex h-7 items-center gap-2 rounded-md pe-2 text-[13px] transition-colors",
                      isActive
                        ? "relative bg-surface text-fg shadow-sm ring-1 ring-border before:absolute before:inset-y-1.5 before:start-0 before:w-0.5 before:rounded-full before:bg-accent"
                        : "text-muted hover:bg-bg-subtle hover:text-fg",
                    )
                  }
                  style={{ paddingInlineStart: (nested ? 28 : 10) + depth * INDENT }}
                >
                  <FolderIcon className="size-3.5 shrink-0" style={{ color: swatch(c.color) }} />
                  <span dir="auto" className="min-w-0 truncate" title={c.name}>
                    {c.name}
                  </span>
                  <span className="ms-auto text-[11px] tabular-nums text-subtle">
                    <bdi dir="ltr">{c.documentCount}</bdi>
                  </span>
                </NavLink>
                {hasKids && (
                  <button
                    type="button"
                    className="absolute inset-y-0 z-20 my-auto grid size-5 place-items-center rounded text-muted hover:bg-border/60 hover:text-fg"
                    style={{ insetInlineStart: 4 + depth * INDENT }}
                    onClick={() => onToggle(c.id)}
                    aria-expanded={isOpen}
                    aria-controls={isOpen ? childId : undefined}
                    aria-label={`${isOpen ? "Collapse" : "Expand"} ${c.name}`}
                  >
                    <ChevronDown className={cn("size-3 motion-safe:transition-transform", !isOpen && "-rotate-90 rtl:rotate-90")} />
                  </button>
                )}
              </div>
              {isOpen && (
                <Branch
                  id={childId}
                  collections={collections}
                  parentId={c.id}
                  depth={depth + 1}
                  open={open}
                  onToggle={onToggle}
                  nested={nested}
                />
              )}
            </li>
          );
        })}
    </ul>
  );
}
