import { NotesTabs } from "@/components/layout/NotesTabs";
import { Picker } from "@/components/ui/Picker";
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { save } from "@tauri-apps/plugin-dialog";
import {
  BookOpen,
  ListFilter,
  ChevronLeft,
  Download,
  MessageSquare,
  FileText,
  Highlighter,
  Pin,
  PinOff,
  Plus,
  Search,
  StickyNote,
  Trash,
} from "lucide-react";
import { toast } from "sonner";
import { api, errorMessage } from "@/services/api";
import { useBreadcrumbs, useAsync } from "@/hooks";
import { useLibrary } from "@/stores/library";
import { useSync } from "@/stores/sync";
import { Button, EmptyState, Input, ResponsivePopover, Skeleton, Tooltip } from "@/components/ui";
import { NoteEditor } from "@/components/notes/NoteEditor";
import { TagPicker } from "@/components/library/TagPicker";
import { HIGHLIGHT_COLORS, isCustomColor, swatchOf } from "@/features/reading/store";
import { cn, formatDate, relativeTime } from "@/utils";
import type { Highlight, HighlightColor, Note } from "@/types";
import { highlightsToMarkdown, notesToMarkdown } from "@/features/annotations/export";
import { flushUndoRemovals, queueUndoRemoval, waitForUndoRemovals } from "@/features/undoRemoval";

async function exportMarkdown(defaultName: string, contents: string) {
  const path = await save({ title: "Export as Markdown", defaultPath: defaultName, filters: [{ name: "Markdown", extensions: ["md"] }] });
  if (!path) return;
  try {
    await api.writeExport(path, contents);
    toast.success("Exported", { description: path });
  } catch (e) {
    toast.error("Export failed", { description: errorMessage(e) });
  }
}

function useAnnotationList<T extends { id: string }>(
  list: () => Promise<T[]>,
  remove: (id: string) => Promise<void>,
  name: "Note" | "Highlight",
  refresh: () => Promise<void>,
) {
  const syncRevision = useSync((s) => s.revision);
  const { data, loading, setData } = useAsync(async () => {
    // A workspace can reopen while a removal from its previous visit is still writing.
    await waitForUndoRemovals();
    return list();
  }, [syncRevision]);
  const [hidden, setHidden] = useState<Set<string>>(() => new Set());
  const visible = useMemo(() => data?.filter((item) => !hidden.has(item.id)) ?? null, [data, hidden]);
  const removeItem = (id: string) => {
    if (hidden.has(id)) return;
    setHidden((items) => new Set(items).add(id));
    const restore = () =>
      setHidden((items) => {
        const next = new Set(items);
        next.delete(id);
        return next;
      });
    queueUndoRemoval({
      message: `${name} deleted`,
      failureMessage: `Could not delete ${name.toLowerCase()}`,
      restore,
      commit: async () => {
        await remove(id);
        setData((items) => (items ?? []).filter((item) => item.id !== id));
        restore();
        void refresh().catch((e) => console.warn(`Could not refresh after deleting ${name.toLowerCase()}`, e));
      },
    });
  };
  return { data: visible, loading, setData, removeItem };
}

function NotesWorkspace() {
  const [params, setParams] = useSearchParams();
  const tags = useLibrary((s) => s.tags);
  const documents = useLibrary((s) => s.documents);
  const refreshTags = useLibrary((s) => s.refreshTags);
  const { data: notes, setData, loading, removeItem } = useAnnotationList(api.listNotes, api.deleteNote, "Note", refreshTags);
  const [q, setQ] = useState("");
  const [tagFilter, setTagFilter] = useState("");
  const selectedId = params.get("note");
  const selected = notes?.find((n) => n.id === selectedId) ?? null;

  const create = async () => {
    try {
      const n = await api.createNote({ title: "", body: "" });
      setData((items) => [n, ...(items ?? [])]);
      setParams({ note: n.id });
    } catch (e) {
      toast.error("Could not create note", { description: errorMessage(e) });
    }
  };

  useEffect(() => {
    if (params.get("new") === "1" && notes) void create();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.get("new"), !!notes]);

  const filtered = useMemo(() => {
    const ql = q.trim().toLowerCase();
    return (notes ?? []).filter(
      (n) =>
        (!tagFilter || n.tagIds.includes(tagFilter)) && (!ql || `${n.title} ${n.body} ${n.documentTitle ?? ""}`.toLowerCase().includes(ql)),
    );
  }, [notes, q, tagFilter]);

  const replace = (n: Note) => setData((items) => (items ?? []).map((x) => (x.id === n.id ? n : x)));
  const update = async (id: string, patch: Parameters<typeof api.updateNote>[1]) => {
    try {
      replace(await api.updateNote(id, patch));
    } catch (e) {
      toast.error("Could not update note", { description: errorMessage(e) });
    }
  };

  return (
    <div className="grid min-h-0 flex-1 grid-cols-[320px_1fr] max-md:grid-cols-1">
      <div className={cn("flex min-h-0 flex-col border-e border-border max-md:border-e-0", selected && "max-md:hidden")}>
        <div className="space-y-2 p-3">
          <div className="flex gap-2">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute start-2.5 top-1/2 size-3.5 -translate-y-1/2 text-subtle" />
              <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search notes…" className="h-8 ps-8" />
            </div>
            <Tooltip content="New note">
              <Button variant="primary" size="icon" className="size-8" onClick={create} aria-label="New note">
                <Plus />
              </Button>
            </Tooltip>
          </div>
          <div className="flex gap-2">
            <Picker
              title="Filter by tag"
              value={tagFilter}
              onChange={setTagFilter}
              className="flex-1 md:h-7 md:text-[12px]"
              options={[{ id: "", label: "All tags" }, ...tags.filter((t) => t.noteCount > 0).map((t) => ({ id: t.id, label: t.name }))]}
            />
            <Tooltip content="Export notes to Markdown">
              <Button
                size="icon-sm"
                className="size-7"
                aria-label="Export notes"
                disabled={!filtered.length}
                onClick={() => exportMarkdown("notes.md", notesToMarkdown(filtered, tags))}
              >
                <Download />
              </Button>
            </Tooltip>
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3 pt-1">
          {loading && !notes ? (
            Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="m-1 h-16" />)
          ) : filtered.length === 0 ? (
            <p className="px-4 py-10 text-center text-[13px] text-subtle">
              {notes?.length ? "No notes match." : "No notes yet. Create one, or add notes while reading."}
            </p>
          ) : (
            filtered.map((n) => (
              <button
                key={n.id}
                onClick={() => setParams({ note: n.id })}
                className={cn(
                  "mb-0.5 block w-full rounded-lg px-3 py-2.5 text-start transition-colors",
                  selectedId === n.id ? "bg-surface shadow-sm ring-1 ring-border" : "hover:bg-bg-subtle",
                )}
              >
                <div className="flex items-center gap-1.5">
                  {n.pinned && <Pin className="size-3 shrink-0 text-accent" />}
                  <span className="truncate text-[13px] font-semibold">
                    <bdi dir="auto">{n.title || "Untitled note"}</bdi>
                  </span>
                </div>
                <div className="mt-0.5 line-clamp-2 text-[12px] text-muted">
                  <bdi dir="auto">{n.body.replace(/[#>*_`[\]]/g, "").slice(0, 140) || "Empty note"}</bdi>
                </div>
                <div className="mt-1 flex items-center gap-1.5 text-[11px] text-subtle">
                  <bdi dir="auto">{relativeTime(n.updatedAt)}</bdi>
                  {n.documentTitle && (
                    <span className="truncate">
                      · <bdi dir="auto">{n.documentTitle}</bdi>
                    </span>
                  )}
                </div>
              </button>
            ))
          )}
        </div>
      </div>
      <div className={cn("min-h-0 overflow-y-auto", !selected && "max-md:hidden")}>
        {selected ? (
          <div className="mx-auto flex max-w-3xl flex-col px-4 py-5 md:px-10 md:py-8">
            <button
              onClick={() => setParams({})}
              className="mb-3 flex items-center gap-1 self-start text-[13px] font-medium text-accent md:hidden"
            >
              <ChevronLeft className="size-4 rtl:-scale-x-100" /> Notes
            </button>
            <div className="mb-4 flex flex-wrap items-center gap-2 text-[12px] text-muted">
              <span>Created {formatDate(selected.createdAt)}</span>
              <span>·</span>
              <Picker
                title="Linked document"
                value={selected.documentId ?? ""}
                onChange={(id) => update(selected.id, { documentId: id || null })}
                className="w-auto md:h-7 md:max-w-72 md:text-[12px]"
                options={[{ id: "", label: "Not linked to a document" }, ...documents.map((d) => ({ id: d.id, label: d.title }))]}
              />
              {selected.documentId && (
                <Link
                  to={`/read/${selected.documentId}${selected.highlightId ? `?hl=${selected.highlightId}` : ""}`}
                  className="flex items-center gap-1 text-accent hover:underline"
                >
                  <BookOpen className="size-3.5" /> Open
                </Link>
              )}
              <div className="ms-auto flex gap-1">
                <Tooltip content={selected.pinned ? "Unpin" : "Pin to top"}>
                  <Button variant="ghost" size="icon-sm" aria-label="Pin" onClick={() => update(selected.id, { pinned: !selected.pinned })}>
                    {selected.pinned ? <PinOff /> : <Pin />}
                  </Button>
                </Tooltip>
                <Tooltip content="Export this note">
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label="Export note"
                    onClick={() => exportMarkdown(`${selected.title || "note"}.md`, notesToMarkdown([selected], tags))}
                  >
                    <Download />
                  </Button>
                </Tooltip>
                <Tooltip content="Delete note">
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label="Delete note"
                    className="hover:text-danger max-md:min-h-11 max-md:min-w-11"
                    onClick={() => removeItem(selected.id)}
                  >
                    <Trash />
                  </Button>
                </Tooltip>
              </div>
            </div>
            {selected.highlightText && (
              <blockquote className="mb-5 border-s-[3px] border-accent ps-4 font-reading text-[14px] italic leading-relaxed text-muted">
                <bdi dir="auto">{selected.highlightText}</bdi>
              </blockquote>
            )}
            <div className="mb-4">
              <TagPicker
                value={selected.tagIds}
                onChange={async (ids) => {
                  await api.setNoteTags(selected.id, ids);
                  replace({ ...selected, tagIds: ids });
                  void refreshTags();
                }}
              />
            </div>
            <NoteEditor key={selected.id} note={selected} onSaved={replace} autoFocus={!selected.body} />
          </div>
        ) : (
          <EmptyState
            icon={StickyNote}
            title="Select a note"
            description="Or create a new one. Notes support headings, lists, checklists, quotes, links and code."
            action={
              <Button variant="primary" onClick={create}>
                <Plus /> New note
              </Button>
            }
            className="h-full"
          />
        )}
      </div>
    </div>
  );
}

function HighlightsWorkspace() {
  const navigate = useNavigate();
  const documents = useLibrary((s) => s.documents);
  const refreshDocuments = useLibrary((s) => s.refreshDocuments);
  const { data, loading, removeItem } = useAnnotationList(api.listHighlights, api.deleteHighlight, "Highlight", refreshDocuments);
  const [q, setQ] = useState("");
  const [color, setColor] = useState<HighlightColor | "">("");
  const [docId, setDocId] = useState("");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filterCount = Number(!!color) + Number(!!docId);
  const reset = () => {
    setColor("");
    setDocId("");
  };

  const filtered = useMemo(() => {
    const ql = q.trim().toLowerCase();
    return (data ?? []).filter(
      (h) =>
        (!color || h.color === color) &&
        (!docId || h.documentId === docId) &&
        (!ql || h.documentTitle?.toLowerCase().includes(ql) || `${h.text} ${h.comment ?? ""}`.toLowerCase().includes(ql)),
    );
  }, [data, q, color, docId]);

  const grouped = useMemo(() => {
    const m = new Map<string, Highlight[]>();
    for (const h of filtered) {
      const items = m.get(h.documentId);
      if (items) items.push(h);
      else m.set(h.documentId, [h]);
    }
    return [...m.entries()];
  }, [filtered]);

  const docsWithHighlights = useMemo(() => {
    const ids = new Set((data ?? []).map((h) => h.documentId));
    return documents.filter((d) => ids.has(d.id));
  }, [data, documents]);

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="sticky top-0 z-10 bg-bg px-4 py-2 md:px-8">
        <div className="mx-auto flex max-w-4xl items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-subtle" />
            <Input
              type="search"
              aria-label="Search highlights, comments and titles"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search"
              className="h-11 rounded-xl ps-9"
            />
          </div>
          <ResponsivePopover
            title="Filter highlights"
            open={filtersOpen}
            onOpenChange={setFiltersOpen}
            className="w-80 p-4"
            trigger={
              <Button
                size="icon"
                className={cn("relative size-11 rounded-xl", filterCount > 0 && "bg-accent-soft text-accent")}
                aria-label={filterCount ? "Filters applied, " + filterCount : "Filter highlights"}
              >
                <ListFilter />
                {!!filterCount && (
                  <span className="absolute -end-1 -top-1 grid size-4 rounded-full bg-accent text-[11px] text-accent-fg">
                    {filterCount}
                  </span>
                )}
              </Button>
            }
          >
            <div className="space-y-4 pt-2">
              <Picker
                title="Filter by document"
                value={docId}
                onChange={setDocId}
                className="w-full"
                options={[{ id: "", label: "All documents" }, ...docsWithHighlights.map((d) => ({ id: d.id, label: d.title }))]}
              />
              <div role="group" aria-label="Highlight colour" className="flex flex-wrap items-center">
                <button
                  type="button"
                  onClick={() => setColor("")}
                  aria-pressed={!color}
                  className="size-11 rounded-xl text-sm aria-pressed:bg-accent-soft aria-pressed:text-accent"
                >
                  All
                </button>
                {[...HIGHLIGHT_COLORS, ...new Set((data ?? []).map((h) => h.color).filter(isCustomColor))].map((c) => (
                  <button
                    type="button"
                    key={c}
                    onClick={() => setColor(c)}
                    aria-label={c}
                    aria-pressed={color === c}
                    className="grid size-11 place-items-center rounded-xl aria-pressed:bg-accent-soft"
                  >
                    <span
                      className={cn(
                        "size-6 rounded-full border border-fg/20",
                        color === c && "ring-2 ring-accent ring-offset-2 ring-offset-surface",
                      )}
                      style={{ background: swatchOf(c) }}
                    />
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Button variant="ghost" disabled={!filterCount} onClick={reset}>
                  Reset
                </Button>
                <Button variant="primary" onClick={() => setFiltersOpen(false)}>
                  Show results ({filtered.length})
                </Button>
              </div>
            </div>
          </ResponsivePopover>
          <Button
            size="icon"
            className="size-11 rounded-xl"
            aria-label="Export highlights as Markdown"
            title="Export highlights as Markdown"
            disabled={!filtered.length}
            onClick={() => exportMarkdown("highlights.md", highlightsToMarkdown(filtered))}
          >
            <Download />
          </Button>
        </div>
      </div>
      <div className="mx-auto max-w-4xl px-4 py-3 md:px-8">
        {loading && !data ? (
          Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="mb-3 h-20" />)
        ) : grouped.length === 0 ? (
          <EmptyState
            icon={Highlighter}
            title={data?.length ? "No matching highlights" : "No highlights yet"}
            description={
              data?.length
                ? "Try a different title, phrase or colour."
                : "Select text in a book and choose a highlight colour to save it here."
            }
            action={
              data?.length ? (
                <Button
                  onClick={() => {
                    reset();
                    setQ("");
                  }}
                >
                  Clear search and filters
                </Button>
              ) : undefined
            }
          />
        ) : (
          grouped.map(([documentId, items]) => (
            <section key={documentId} className="mb-8">
              <button onClick={() => navigate(`/read/${documentId}`)} className="mb-3 flex items-center gap-2 text-start hover:text-accent">
                <FileText className="size-4 text-subtle" />
                <h3 className="font-serif text-[19px] font-medium">
                  <bdi dir="auto">{items[0].documentTitle}</bdi>
                </h3>
                <span className="text-[12px] text-subtle">{items.length}</span>
              </button>
              <div className="space-y-2">
                {items.map((h) => (
                  <div
                    key={h.id}
                    className="flex items-start rounded-xl border border-border bg-surface shadow-sm transition-colors hover:border-border-strong"
                  >
                    <button
                      onClick={() => navigate(`/read/${h.documentId}?hl=${h.id}`)}
                      className="flex min-w-0 flex-1 gap-3 rounded-lg p-3.5 text-start max-md:min-h-11"
                    >
                      <span className="w-1 shrink-0 rounded-full" style={{ background: swatchOf(h.color) }} />
                      <span className="min-w-0 flex-1">
                        <span className="block font-reading text-[14px] leading-relaxed">
                          <bdi dir="auto">{h.text}</bdi>
                        </span>
                        {h.comment && (
                          <span className="mt-2 flex items-start gap-1.5 text-[13px] text-muted">
                            <MessageSquare className="mt-0.5 size-3.5 shrink-0" />
                            <bdi dir="auto">{h.comment}</bdi>
                          </span>
                        )}
                        <span className="mt-1.5 block text-[11px] text-subtle">
                          {h.label && (
                            <>
                              <bdi dir="ltr">{h.label}</bdi> ·{" "}
                            </>
                          )}
                          <bdi dir="ltr">{formatDate(h.createdAt)}</bdi>
                        </span>
                      </span>
                    </button>
                    <Tooltip content="Delete highlight">
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label="Delete highlight"
                        className="me-2 mt-2 hover:text-danger max-md:min-h-11 max-md:min-w-11"
                        onClick={() => removeItem(h.id)}
                      >
                        <Trash />
                      </Button>
                    </Tooltip>
                  </div>
                ))}
              </div>
            </section>
          ))
        )}
      </div>
    </div>
  );
}

export function NotesPage() {
  const [params] = useSearchParams();
  const view = params.get("view") === "highlights" ? "highlights" : "notes";
  useBreadcrumbs([{ label: "Notes & Highlights" }]);
  useEffect(
    () => () => {
      void flushUndoRemovals();
    },
    [view],
  );
  return (
    <div className="flex h-full flex-col">
      <div className="hidden items-center justify-between gap-3 px-8 py-5 md:flex">
        <h1 className="hidden font-serif text-[28px] font-medium md:block">Notes &amp; Highlights</h1>
        <NotesTabs />
      </div>
      <div className="flex min-h-0 flex-1 flex-col md:border-t border-border">
        {view === "notes" ? <NotesWorkspace /> : <HighlightsWorkspace />}
      </div>
    </div>
  );
}
