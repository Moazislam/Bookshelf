import { Picker } from "@/components/ui/Picker";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ArrowUpDown,
  BookOpen,
  CircleDot,
  CloudDownload,
  FolderPlus,
  LayoutGrid,
  LibraryBig,
  List,
  ListFilter,
  Search,
  Star,
  Tag,
  Trash,
  Upload,
  X,
} from "lucide-react";
import { Button, Checkbox, EmptyState, Input, ResponsivePopover, SegmentedControl, Skeleton } from "@/components/ui";
import { FirstBookCard } from "./FirstBookCard";
import { usePhoneLayout } from "@/components/ui/Sheet";
import { DocumentCard, DocumentRow, documentListColumns } from "./DocumentCard";
import { useBookReturn } from "./DocumentCover";
import { requestLibraryRemoval, useDocDialogs } from "./DocumentDialogs";
import { ShelfView } from "./ShelfView";
import { useContainerWidth, useScrollParent } from "./virtualLayout";
import { collectionOptions } from "./CollectionDialog";
import { useLibrary } from "@/stores/library";
import { useSettings } from "@/stores/settings";
import { useSync } from "@/stores/sync";
import { pickAndImportFiles } from "@/features/documents/importer";
import { addTag, addToCollection, removeFromCollection, setFavorite, setStatus } from "@/features/documents/actions";
import { isMobile } from "@/services/api";
import { cn, FORMAT_LABEL, SHELF_LABEL, SHELF_OF, SHELF_SHORT_LABEL, SHELVES, STATUSES, STATUS_LABEL, swatch, type Shelf } from "@/utils";
import type { DocFormat, Document, ReadingStatus } from "@/types";

export interface Preset {
  status?: ReadingStatus;
  favorites?: boolean;
  collectionId?: string;
  includeSubcollections?: boolean;
}

type SortKey = "added" | "opened" | "title" | "author" | "progress" | "size";
const SORTS: { key: SortKey; label: string }[] = [
  { key: "added", label: "Recently added" },
  { key: "opened", label: "Recently opened" },
  { key: "title", label: "Title" },
  { key: "author", label: "Author" },
  { key: "progress", label: "Reading progress" },
  { key: "size", label: "File size" },
];

interface Filters {
  formats: DocFormat[];
  statuses: ReadingStatus[];
  tagIds: string[];
  collectionId: string;
  author: string;
  added: "any" | "7" | "30" | "365";
  favorites: boolean;
}
const EMPTY: Filters = { formats: [], statuses: [], tagIds: [], collectionId: "", author: "", added: "any", favorites: false };

function compare(sort: SortKey, a: Document, b: Document) {
  switch (sort) {
    case "added":
      return b.addedAt - a.addedAt;
    case "opened":
      return (b.openedAt ?? 0) - (a.openedAt ?? 0);
    case "title":
      return a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: "base" });
    case "author":
      return (a.author ?? "￿").localeCompare(b.author ?? "￿", undefined, { sensitivity: "base" });
    case "progress":
      return b.progress - a.progress;
    case "size":
      return b.fileSize - a.fileSize;
  }
}

function descendants(collections: { id: string; parentId: string | null }[], id: string): Set<string> {
  const out = new Set([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const c of collections)
      if (c.parentId && out.has(c.parentId) && !out.has(c.id)) {
        out.add(c.id);
        grew = true;
      }
  }
  return out;
}

export function LibraryView({
  preset = {},
  emptyTitle,
  emptyDescription,
  showFirstBookCard,
}: {
  preset?: Preset;
  emptyTitle?: string;
  emptyDescription?: string;
  showFirstBookCard?: boolean;
}) {
  const loadFailed = useLibrary((s) => s.loadFailed);
  const loaded = useLibrary((s) => s.loaded);
  const documents = useLibrary((s) => s.documents);
  const byId = useLibrary((s) => s.byId);
  const collections = useLibrary((s) => s.collections);
  const tags = useLibrary((s) => s.tags);
  const view = useSettings((s) => s.values["library.view"]);
  const layout = useSettings((s) => s.values["library.layout"]);
  const sortSetting = useSettings((s) => s.values["library.sort"]);
  const shelfSetting = useSettings((s) => s.values["library.shelf"]);
  const setSetting = useSettings((s) => s.set);
  const openRemove = useDocDialogs((s) => s.openRemove);

  const [text, setText] = useState("");
  const [filters, setFilters] = useState<Filters>(EMPTY);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const lastClicked = useRef<string | null>(null);
  const sort = (SORTS.some((s) => s.key === sortSetting) ? sortSetting : "added") as SortKey;

  const tagName = useMemo(() => Object.fromEntries(tags.map((t) => [t.id, t.name])), [tags]);
  const authors = useMemo(
    () => [...new Set(documents.map((d) => d.author).filter(Boolean) as string[])].sort((a, b) => a.localeCompare(b)),
    [documents],
  );

  // Everything this page shows before the tabs, search and filters apply.
  const inScope = useMemo(() => {
    const scope = preset.collectionId ? descendants(collections, preset.collectionId) : null;
    const ids = scope && (preset.includeSubcollections ? scope : new Set([preset.collectionId!]));
    return documents.filter((d) => {
      if (preset.status && d.status !== preset.status) return false;
      if (preset.favorites && !d.favorite) return false;
      if (ids && !d.collectionIds.some((c) => ids.has(c))) return false;
      return true;
    });
  }, [documents, collections, preset.collectionId, preset.includeSubcollections, preset.status, preset.favorites]);
  const shelfCounts = useMemo(() => {
    const counts: Record<Shelf, number> = { books: 0, documents: 0, presentations: 0 };
    for (const d of inScope) counts[SHELF_OF[d.format]]++;
    return counts;
  }, [inScope]);
  // Tabs appear only when there is more than one kind to tell apart.
  const shelves = SHELVES.filter((s) => shelfCounts[s] > 0);
  const shelf: Shelf | "all" = shelves.length > 1 && shelves.includes(shelfSetting as Shelf) ? (shelfSetting as Shelf) : "all";
  const chooseShelf = (next: Shelf | "all") => {
    setSetting("library.shelf", next);
    // A format chip from another tab would hide everything.
    if (next !== "all") setFilters((f) => ({ ...f, formats: f.formats.filter((format) => SHELF_OF[format] === next) }));
  };

  const filtered = useMemo(() => {
    const q = text.trim().toLowerCase();
    const filterCol = filters.collectionId ? descendants(collections, filters.collectionId) : null;
    const since = filters.added === "any" ? 0 : Date.now() - Number(filters.added) * 86400000;
    return inScope
      .filter((d) => {
        if (shelf !== "all" && SHELF_OF[d.format] !== shelf) return false;
        if (filters.formats.length && !filters.formats.includes(d.format)) return false;
        if (filters.statuses.length && !filters.statuses.includes(d.status)) return false;
        if (filters.tagIds.length && !filters.tagIds.every((t) => d.tagIds.includes(t))) return false;
        if (filterCol && !d.collectionIds.some((c) => filterCol.has(c))) return false;
        if (filters.author && d.author !== filters.author) return false;
        if (filters.favorites && !d.favorite) return false;
        if (since && d.addedAt < since) return false;
        if (q) {
          const hay = `${d.title} ${d.author ?? ""} ${d.fileName} ${d.tagIds.map((t) => tagName[t]).join(" ")}`.toLowerCase();
          if (!q.split(/\s+/).every((w) => hay.includes(w))) return false;
        }
        return true;
      })
      .sort((a, b) => compare(sort, a, b));
  }, [inScope, collections, shelf, filters, text, sort, tagName]);

  // Drop selections that are no longer visible.
  useEffect(() => {
    setSelected((s) => {
      const visible = new Set(filtered.map((d) => d.id));
      const next = new Set([...s].filter((id) => visible.has(id)));
      return next.size === s.size ? s : next;
    });
  }, [filtered]);

  const onSelect = useCallback(
    (id: string, e: React.MouseEvent) => {
      setSelected((prev) => {
        const next = new Set(prev);
        if (e.shiftKey && lastClicked.current) {
          const ids = filtered.map((d) => d.id);
          const [a, b] = [ids.indexOf(lastClicked.current), ids.indexOf(id)].sort((x, y) => x - y);
          if (a >= 0) ids.slice(a, b + 1).forEach((x) => next.add(x));
        } else if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
      lastClicked.current = id;
    },
    [filtered],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || (e.target instanceof Element && e.target.closest('[role="dialog"], [role="menu"]'))) return;
      if (e.key === "Escape") setSelected(new Set());
      if (
        (e.ctrlKey || e.metaKey) &&
        e.key.toLowerCase() === "a" &&
        !(e.target as HTMLElement).closest("input,textarea,[contenteditable]")
      ) {
        e.preventDefault();
        setSelected(new Set(filtered.map((d) => d.id)));
      }
      if (e.key === "Delete" && selected.size && !(e.target as HTMLElement).closest("input,textarea,[contenteditable]")) {
        e.preventDefault();
        requestLibraryRemoval([...selected]);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [filtered, selected]);

  const activeFilters =
    filters.formats.length +
    filters.statuses.length +
    filters.tagIds.length +
    (filters.collectionId ? 1 : 0) +
    (filters.author ? 1 : 0) +
    (filters.added !== "any" ? 1 : 0) +
    (filters.favorites ? 1 : 0);
  const toggle = <K extends "formats" | "statuses" | "tagIds">(k: K, v: Filters[K][number]) =>
    setFilters((f) => ({
      ...f,
      [k]: (f[k] as string[]).includes(v as string) ? (f[k] as string[]).filter((x) => x !== v) : [...(f[k] as string[]), v],
    }));

  const ids = [...selected];
  const firstStatus = byId[ids[0]]?.status;
  const sharedStatus = ids.every((id) => byId[id]?.status === firstStatus) ? firstStatus : undefined;
  const collectionId = preset.collectionId;
  const selectedInCollection =
    collectionId && selected.size > 0 && documents.some((d) => selected.has(d.id) && d.collectionIds.includes(collectionId));
  const selectedFileIds = ids.filter((id) => {
    const doc = byId[id];
    return Boolean(doc && !doc.remoteOnly);
  });
  const selectedHasFiles = selectedFileIds.length > 0;
  const selectedRemoteIds = ids.filter((id) => Boolean(byId[id]?.remoteOnly));
  const syncEnabled = useSync((s) => Boolean(s.status?.enabled));
  const downloadBooks = useSync((s) => s.downloadBooks);

  if (!loaded) {
    if (view === "list") {
      return (
        <div role="status" aria-label="Loading library" className="mx-4 my-4 overflow-hidden rounded-lg border border-border md:mx-8">
          {Array.from({ length: 8 }, (_, i) => (
            <div key={i} className="flex h-14 items-center gap-3 border-b border-border/70 px-4 last:border-b-0">
              <Skeleton className="h-10 w-7 shrink-0 rounded-[3px]" />
              <div className="w-36 max-w-1/2 space-y-1.5">
                <Skeleton className="h-3 w-full" />
                <Skeleton className="h-2.5 w-2/3" />
              </div>
            </div>
          ))}
        </div>
      );
    }
    if (view === "shelf") {
      return (
        <div role="status" aria-label="Loading library" className="mx-4 my-4 flex h-57 items-end gap-[3px] overflow-hidden md:mx-8">
          {Array.from({ length: 28 }, (_, i) => (
            <Skeleton key={i} className={cn("w-11 shrink-0 rounded-[3px]", ["h-52", "h-54", "h-56"][(i * 5) % 3])} />
          ))}
        </div>
      );
    }
    return (
      <div
        role="status"
        aria-label="Loading library"
        className="mx-4 my-4 grid grid-cols-2 gap-3 min-[430px]:grid-cols-3 md:mx-8 md:grid-cols-[repeat(auto-fill,minmax(168px,1fr))]"
      >
        {Array.from({ length: 12 }).map((_, i) => (
          <div key={i} className="md:p-2">
            <Skeleton className="aspect-[2/3] w-full rounded-[5px]" />
            <Skeleton className="mt-2.5 h-3.5 w-4/5" />
            <Skeleton className="mt-1.5 h-3 w-1/2" />
            <Skeleton className="mt-1.5 h-2.5 w-1/3" />
          </div>
        ))}
      </div>
    );
  }

  if (loadFailed || (showFirstBookCard && documents.length === 0)) {
    return (
      <div className="mx-4 my-4">
        <FirstBookCard />
      </div>
    );
  }

  if (!inScope.length && !selected.size) {
    return (
      <EmptyState
        icon={preset.favorites ? Star : BookOpen}
        title={emptyTitle ?? "Nothing here yet"}
        description={emptyDescription}
        action={
          preset.collectionId ? (
            <Button variant="primary" onClick={() => pickAndImportFiles(preset.collectionId)}>
              <Upload /> Import into this collection
            </Button>
          ) : documents.length === 0 ? (
            <Button className="md:hidden" onClick={() => pickAndImportFiles()}>
              <Upload /> Add books
            </Button>
          ) : undefined
        }
      />
    );
  }

  const sortTrigger = (
    <Button className="h-11 md:h-8">
      <ArrowUpDown /> <span className="md:hidden">Sort</span>
      <span className="hidden md:inline">{SORTS.find((s) => s.key === sort)?.label}</span>
    </Button>
  );

  return (
    <div className="flex flex-col" data-library-selecting={selected.size > 0 || undefined}>
      {/* Toolbar and bulk actions stick together on tablets/desktop so a wrapped toolbar is never covered.
          On phones only the toolbar sticks. Let it scroll away on short screens so books stay reachable above Add books. */}
      <div className="md:sticky md:top-0 md:z-10 max-md:contents">
        {shelves.length > 1 && (
          <div
            role="group"
            aria-label="Document type"
            className="flex gap-1 overflow-x-auto border-b border-border/60 bg-bg px-4 [scrollbar-width:none] md:bg-bg/90 md:backdrop-blur md:px-8"
          >
            {(["all", ...shelves] as const).map((s) => (
              <button
                key={s}
                type="button"
                aria-pressed={shelf === s}
                onClick={() => chooseShelf(s)}
                className={cn(
                  "-mb-px inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-t-md border-b-2 px-2.5 text-[13px] font-medium transition-colors md:min-h-9",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent",
                  shelf === s ? "border-accent text-fg" : "border-transparent text-muted hover:text-fg",
                )}
              >
                {s === "all" ? (
                  "All"
                ) : (
                  <>
                    <span className="sm:hidden">{SHELF_SHORT_LABEL[s]}</span>
                    <span className="max-sm:hidden">{SHELF_LABEL[s]}</span>
                  </>
                )}
                <span dir="ltr" className="text-[11px] tabular-nums text-subtle">
                  {s === "all" ? inScope.length : shelfCounts[s]}
                </span>
              </button>
            ))}
          </div>
        )}
        {/* Toolbar */}
        <div className="flex flex-wrap items-center gap-2 border-b border-border/60 bg-bg px-4 md:px-8 py-3 md:bg-bg/90 md:backdrop-blur max-md:[@media(min-height:36rem)]:sticky max-md:top-0 max-md:z-10">
          <div className="relative w-full md:w-64">
            <Search className="pointer-events-none absolute start-2.5 top-1/2 size-3.5 -translate-y-1/2 text-subtle" />
            <Input
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="Filter by title, author, tag…"
              className="h-11 ps-8 md:h-8"
            />
          </div>
          <ResponsivePopover
            title="Filters"
            align="start"
            className="w-[440px] p-4"
            trigger={
              <Button size="md" className="h-11 md:h-8">
                <ListFilter /> Filters
                {activeFilters > 0 && (
                  <span
                    dir="ltr"
                    className="grid size-4.5 place-items-center rounded-full bg-accent text-[10px] font-semibold text-accent-fg"
                  >
                    {activeFilters}
                  </span>
                )}
              </Button>
            }
          >
            <div className="grid grid-cols-2 gap-x-6 gap-y-4 text-[13px]">
              <div>
                <div className="mb-2 text-[12px] font-medium text-subtle">Format</div>
                <div className="flex flex-wrap gap-1.5">
                  {(["pdf", "epub", "cbz", "docx", "pptx", "txt", "md"] as DocFormat[])
                    .filter((f) => shelf === "all" || SHELF_OF[f] === shelf)
                    .map((f) => (
                      <Chip key={f} on={filters.formats.includes(f)} onClick={() => toggle("formats", f)}>
                        {FORMAT_LABEL[f]}
                      </Chip>
                    ))}
                </div>
              </div>
              <div>
                <div className="mb-2 text-[12px] font-medium text-subtle">Status</div>
                <div className="flex flex-wrap gap-1.5">
                  {STATUSES.map((s) => (
                    <Chip key={s} on={filters.statuses.includes(s)} onClick={() => toggle("statuses", s)}>
                      {STATUS_LABEL[s]}
                    </Chip>
                  ))}
                </div>
              </div>
              <div className="col-span-2">
                <div className="mb-2 text-[12px] font-medium text-subtle">Tags (match all)</div>
                {tags.length ? (
                  <div className="flex max-h-24 flex-wrap gap-1.5 overflow-y-auto">
                    {tags.map((t) => (
                      <Chip key={t.id} on={filters.tagIds.includes(t.id)} onClick={() => toggle("tagIds", t.id)}>
                        <span className="size-1.5 rounded-full" style={{ background: swatch(t.color) }} />
                        <bdi dir="auto">{t.name}</bdi>
                      </Chip>
                    ))}
                  </div>
                ) : (
                  <p className="text-[12px] text-subtle">No tags yet.</p>
                )}
              </div>
              <label className="flex min-w-0 flex-col gap-1.5 max-sm:col-span-2">
                <span className="text-[12px] font-medium text-subtle">Author</span>
                <Picker
                  title="Author"
                  value={filters.author}
                  onChange={(author) => setFilters({ ...filters, author })}
                  className="md:h-8"
                  options={[{ id: "", label: "Any author" }, ...authors.map((id) => ({ id, label: id }))]}
                />
              </label>
              {!preset.collectionId && (
                <label className="flex min-w-0 flex-col gap-1.5 max-sm:col-span-2">
                  <span className="text-[12px] font-medium text-subtle">Collection</span>
                  <Picker
                    title="Collection"
                    value={filters.collectionId}
                    onChange={(collectionId) => setFilters({ ...filters, collectionId })}
                    className="md:h-8"
                    options={[{ id: "", label: "Any collection" }, ...collectionOptions(collections)]}
                  />
                </label>
              )}
              <label className="flex min-w-0 flex-col gap-1.5 max-sm:col-span-2">
                <span className="text-[12px] font-medium text-subtle">Date added</span>
                <Picker
                  title="Date added"
                  value={filters.added}
                  onChange={(added) => setFilters({ ...filters, added })}
                  className="md:h-8"
                  options={[
                    { id: "any", label: "Any time" },
                    { id: "7", label: "Last 7 days" },
                    { id: "30", label: "Last 30 days" },
                    { id: "365", label: "Last year" },
                  ]}
                />
              </label>
              {!preset.favorites && (
                <Checkbox
                  className="pb-1.5 max-sm:col-span-2 md:items-end"
                  checked={filters.favorites}
                  onChange={(e) => setFilters({ ...filters, favorites: e.target.checked })}
                  label="Favorites only"
                />
              )}
            </div>
            {activeFilters > 0 && (
              <div className="mt-4 flex justify-end border-t border-border pt-3">
                <Button variant="ghost" size="sm" className="max-md:min-h-11" onClick={() => setFilters(EMPTY)}>
                  Clear all filters
                </Button>
              </div>
            )}
          </ResponsivePopover>
          <Picker
            title="Sort by"
            trigger={sortTrigger}
            value={sort}
            options={SORTS.map(({ key, label }) => ({ id: key, label }))}
            onChange={(key) => setSetting("library.sort", key)}
          />
          <span className="text-[12px] text-subtle max-[390px]:hidden">
            <bdi dir="ltr">
              {filtered.length} {filtered.length === 1 ? "document" : "documents"}
            </bdi>
          </span>
          {/* Wraps to its own line on the narrowest phones: keep it clear of the floating Add books button. */}
          <div className="ms-auto flex flex-wrap gap-2 max-[359px]:ms-0">
            <SegmentedControl<"default" | "shelf">
              groupLabel="Library view"
              size="sm"
              value={view === "shelf" ? "shelf" : "default"}
              onChange={(mode) => {
                // An older version saved only the view, so save the layout before the view replaces it.
                if (view !== "shelf") setSetting("library.layout", view);
                setSetting("library.view", mode === "shelf" ? "shelf" : layout);
              }}
              options={[
                {
                  value: "default",
                  label: (
                    <>
                      <LayoutGrid />
                      Default
                    </>
                  ),
                },
                {
                  value: "shelf",
                  label: (
                    <>
                      <LibraryBig />
                      Bookshelf
                    </>
                  ),
                },
              ]}
            />
            {view !== "shelf" && (
              <SegmentedControl<"grid" | "list">
                groupLabel="Default layout"
                size="sm"
                value={view}
                onChange={(next) => {
                  setSetting("library.view", next);
                  setSetting("library.layout", next);
                }}
                options={[
                  { value: "grid", label: <LayoutGrid />, title: "Grid view" },
                  { value: "list", label: <List />, title: "List view" },
                ]}
              />
            )}
          </div>
        </div>

        {/* Bulk actions */}
        {selected.size > 0 && (
          <div className="mx-4 md:mx-8 mt-3 flex flex-wrap items-center gap-1.5 rounded-lg border border-accent/30 bg-accent-soft px-3 py-1.5 shadow-sm animate-slide-up max-md:[&_button]:min-h-11 max-md:motion-reduce:animate-none">
            <span className="me-2 whitespace-nowrap text-[13px] font-medium">
              <bdi dir="ltr">{selected.size}</bdi> selected
            </span>
            {selectedRemoteIds.length > 0 && syncEnabled && (
              <Button
                variant="primary"
                size="sm"
                className="max-md:min-h-11"
                onClick={() => {
                  downloadBooks(selectedRemoteIds);
                  setSelected(new Set());
                }}
              >
                <CloudDownload /> Download ({selectedRemoteIds.length})
              </Button>
            )}
            <Picker
              title="Reading status"
              value={sharedStatus}
              trigger={
                <Button variant="ghost" size="sm">
                  <CircleDot /> Status
                </Button>
              }
              options={STATUSES.map((id) => ({ id, label: STATUS_LABEL[id] }))}
              onChange={(status) => setStatus(ids, status)}
            />
            <Button variant="ghost" size="sm" onClick={() => setFavorite(ids, !ids.every((i) => byId[i]?.favorite))}>
              <Star /> Favorite
            </Button>
            <Picker
              title="Add to collection"
              trigger={
                <Button variant="ghost" size="sm">
                  <FolderPlus /> Add to collection
                </Button>
              }
              options={collectionOptions(collections)}
              emptyLabel="No collections yet"
              onChange={(id) => {
                const collection = collections.find((c) => c.id === id);
                if (collection) void addToCollection(ids, id, collection.name);
              }}
            />
            <Picker
              title="Add tag"
              trigger={
                <Button variant="ghost" size="sm">
                  <Tag /> Tag
                </Button>
              }
              options={tags.map((tag) => ({ id: tag.id, label: tag.name }))}
              emptyLabel="No tags yet"
              onChange={(id) => addTag(ids, id)}
            />
            <span className="mx-1 h-4 w-px bg-border-strong" />
            {collectionId && selectedInCollection && (
              <Button variant="ghost" size="sm" className="max-md:min-h-11" onClick={() => removeFromCollection(ids, collectionId)}>
                Remove from collection
              </Button>
            )}
            <Button
              variant="ghost"
              size="sm"
              className="text-danger hover:text-danger max-md:min-h-11"
              onClick={() => requestLibraryRemoval(ids)}
            >
              <Trash /> {isMobile() ? "Remove from library…" : "Remove from library"}
            </Button>
            {!isMobile() && selectedHasFiles && (
              <Button
                variant="ghost"
                size="sm"
                className="text-danger hover:text-danger max-md:min-h-11"
                onClick={() => openRemove(selectedFileIds)}
              >
                Remove and delete files…
              </Button>
            )}
            <Button variant="ghost" size="icon-sm" className="ms-auto" onClick={() => setSelected(new Set())} aria-label="Clear selection">
              <X />
            </Button>
          </div>
        )}
      </div>

      {/* Content */}
      {filtered.length === 0 ? (
        <EmptyState
          icon={preset.favorites ? Star : BookOpen}
          title="No matches"
          description="Try a different search or clear your filters."
          action={
            <Button
              onClick={() => {
                setText("");
                setFilters(EMPTY);
                chooseShelf("all");
              }}
            >
              Clear filters
            </Button>
          }
        />
      ) : view === "list" ? (
        <VirtualList docs={filtered} selected={selected} onSelect={onSelect} tagName={tagName} />
      ) : view === "shelf" ? (
        <ShelfView docs={filtered} selected={selected} onSelect={onSelect} />
      ) : (
        <VirtualGrid docs={filtered} selected={selected} onSelect={onSelect} />
      )}
    </div>
  );
}

function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      className={cn(
        "inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-[13px] transition-colors max-md:min-h-11 max-md:active:bg-bg-subtle max-md:motion-reduce:transition-none",
        on ? "border-accent/40 bg-accent-soft text-fg" : "border-border text-muted hover:text-fg",
      )}
    >
      {children}
    </button>
  );
}

function VirtualGrid({
  docs,
  selected,
  onSelect,
}: {
  docs: Document[];
  selected: Set<string>;
  onSelect: (id: string, e: React.MouseEvent) => void;
}) {
  const phone = usePhoneLayout();
  const returnPosition = useBookReturn()?.scrollTop ?? 0;
  const ref = useRef<HTMLDivElement>(null);
  const width = useContainerWidth(ref);
  const gap = 12;
  const minCard = 168;
  const cols = phone ? (width >= 398 ? 3 : 2) : Math.max(2, Math.floor((width + gap) / (minCard + gap)));
  const cardW = width ? (width - gap * (cols - 1)) / cols : minCard;
  const rowH = cardW * 1.5 + (phone ? 102 : 92);
  const rows = Math.ceil(docs.length / cols);
  const getScroll = useScrollParent();
  const virtualizer = useVirtualizer({
    count: rows,
    getScrollElement: getScroll,
    estimateSize: () => rowH,
    initialOffset: returnPosition,
    overscan: 3,
    scrollMargin: ref.current?.offsetTop ?? 0,
  });
  // ResizeObserver tracks the real row heights. Clearing measured sizes after
  // a resize would revert visible rows to the estimate until the next resize.
  const selecting = selected.size > 0;
  return (
    <div ref={ref} className="relative mx-4 md:mx-8 my-4" style={{ height: virtualizer.getTotalSize() }}>
      {width > 0 &&
        virtualizer.getVirtualItems().map((row) => (
          <div
            key={row.key}
            data-index={row.index}
            ref={virtualizer.measureElement}
            className="absolute inset-x-0 grid pb-3"
            style={{
              top: row.start - virtualizer.options.scrollMargin,
              minHeight: rowH,
              gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
              columnGap: gap,
            }}
          >
            {docs.slice(row.index * cols, row.index * cols + cols).map((d) => (
              <DocumentCard key={d.id} doc={d} selected={selected.has(d.id)} selecting={selecting} onSelect={onSelect} />
            ))}
          </div>
        ))}
    </div>
  );
}

function VirtualList({
  docs,
  selected,
  onSelect,
  tagName,
}: {
  docs: Document[];
  selected: Set<string>;
  onSelect: (id: string, e: React.MouseEvent) => void;
  tagName: Record<string, string>;
}) {
  const returnPosition = useBookReturn()?.scrollTop ?? 0;
  const ref = useRef<HTMLDivElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const wrapWidth = useContainerWidth(wrapRef);
  const getScroll = useScrollParent();
  const virtualizer = useVirtualizer({
    count: docs.length,
    getScrollElement: getScroll,
    estimateSize: () => 56,
    initialOffset: returnPosition,
    overscan: 10,
    scrollMargin: ref.current?.offsetTop ?? 0,
  });
  const selecting = selected.size > 0;
  // Below ~46rem the optional columns no longer fit next to a readable title.
  const compact = wrapWidth > 0 && wrapWidth < 736;
  return (
    <div ref={wrapRef} className="mx-4 md:mx-8 my-4 overflow-hidden rounded-lg border border-border bg-surface/50">
      <div
        className={cn(
          "grid h-9 items-center gap-3 border-b border-border bg-bg-subtle/60 px-3 text-[12px] font-medium text-subtle",
          documentListColumns(compact),
        )}
      >
        <span />
        <span>Title</span>
        <span>Author</span>
        <span>Format</span>
        <span>Status</span>
        <span>Progress</span>
        <span className="text-end">Size</span>
        <span />
      </div>
      <div ref={ref} className="relative" style={{ height: virtualizer.getTotalSize() }}>
        {virtualizer.getVirtualItems().map((item) => {
          const d = docs[item.index];
          return (
            <DocumentRow
              key={d.id}
              doc={d}
              selected={selected.has(d.id)}
              selecting={selecting}
              onSelect={onSelect}
              tagNames={d.tagIds
                .map((t) => tagName[t])
                .filter(Boolean)
                .join(" · ")}
              compact={compact}
              style={{ position: "absolute", top: item.start - virtualizer.options.scrollMargin, insetInline: 0 }}
            />
          );
        })}
      </div>
    </div>
  );
}
