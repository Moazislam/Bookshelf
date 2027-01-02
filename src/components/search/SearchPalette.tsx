import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Command } from "cmdk";
import { Dialog, DialogContent, fieldBase, Kbd, Spinner } from "@/components/ui";
import {
  BookOpen,
  ChartColumn,
  FileText,
  Highlighter,
  LayoutDashboard,
  Layers,
  Library,
  MessageSquareHeart,
  Search,
  SlidersHorizontal,
  Settings,
  Sparkles,
  StickyNote,
  Upload,
} from "lucide-react";
import { api } from "@/services/api";
import { useUI } from "@/stores/ui";
import { useLibrary } from "@/stores/library";
import { useSetting } from "@/stores/settings";
import { openFeedback } from "@/features/feedback/store";
import { swatchOf } from "@/features/reading/store";
import { useDebouncedValue } from "@/hooks";
import { cn, FORMAT_LABEL, snippetParts } from "@/utils";
import { BookTransitionCover, useBookReturn, useOpenBook } from "@/components/library/DocumentCover";
import { pickAndImportFiles } from "@/features/documents/importer";
import type { SearchResults } from "@/types";

function Snippet({ text, className }: { text: string; className?: string }) {
  return (
    <span className={cn("line-clamp-2 text-[13px] text-muted", className)}>
      <bdi dir="auto">
        {snippetParts(text).map((p, i) =>
          p.hit ? (
            <mark key={i} className="rounded-sm bg-accent-soft px-0.5 font-medium text-fg">
              {p.text}
            </mark>
          ) : (
            <span key={i}>{p.text}</span>
          ),
        )}
      </bdi>
    </span>
  );
}

const itemCls =
  "flex cursor-default items-start gap-3 rounded-xl px-3 py-2 text-[13px] max-md:min-h-12 max-md:text-base data-[selected=true]:bg-accent-soft";
const groupCls =
  "[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:pt-3 max-md:[&_[cmdk-group-heading]]:pt-0 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-subtle";
const coverCls = "h-11 w-8 shrink-0 rounded-[3px]";

interface SearchOrigin {
  query: string;
  results: SearchResults | null;
  filters: typeof noFilters;
  selected: string;
  scrollTop: number;
}

const noFilters = { book: "", format: "", collection: "", tag: "", type: "" };
const searchOrigins = new Map<string, SearchOrigin>();

/** Typing one of these words while searching also offers the feedback window. */
const FEEDBACK_QUERY = /\b(feedback|bug|report|contact|support|suggest)/i;
/** Question or calculator phrasing offers a quick hand-off to the Built-in Assistant. */
const ASSISTANT_QUERY =
  /(\?$|^(?:who|what|where|when|why|how|summarize|summarise|summary|recap|define|word count|reading time|time left|\/)\b)/i;

export function SearchPalette() {
  const searchOpen = useUI((s) => s.searchOpen);
  const setSearchOpen = useUI((s) => s.setSearchOpen);
  const assistantEnabled = useSetting("assistant.enabled");
  const byId = useLibrary((s) => s.byId);
  const { key } = useLocation();
  const navigate = useNavigate();
  const openBook = useOpenBook();
  const returnedBook = useBookReturn();
  const [restored] = useState(() => (returnedBook?.source.startsWith("search-") ? searchOrigins.get(key) : undefined));
  const [restoring, setRestoring] = useState(!!restored);
  const open = searchOpen || restoring;
  const setOpen = (value: boolean) => {
    setRestoring(false);
    setSearchOpen(value);
  };
  const [query, setQuery] = useState(restored?.query ?? "");
  const q = useDebouncedValue(query.trim(), 160);
  const [results, setResults] = useState<SearchResults | null>(restored?.results ?? null);
  const [filters, setFilters] = useState(restored?.filters ?? noFilters);
  const [filtersExpanded, setFiltersExpanded] = useState(false);
  const activeCount = Object.values(filters).filter(Boolean).length;
  const tags = useLibrary((s) => s.tags);
  const collections = useLibrary((s) => s.collections);
  const docs = Object.values(byId);
  const [loading, setLoading] = useState(false);
  const leavingForBook = useRef(false);
  const list = useRef<HTMLDivElement | null>(null);
  const setList = useCallback(
    (element: HTMLDivElement | null) => {
      list.current = element;
      if (element && restoring && restored) element.scrollTop = restored.scrollTop;
    },
    [restored, restoring],
  );

  useLayoutEffect(
    () => () => {
      // Keep the selected result mounted until the Router captures the old view.
      if (leavingForBook.current) setSearchOpen(false);
    },
    [setSearchOpen],
  );

  useEffect(() => {
    if (!open) {
      setQuery("");
      setFilters(noFilters);
      setFiltersExpanded(false);
    }
  }, [open]);

  useEffect(() => {
    if (!q) {
      setLoading(false);
      setResults(null);
      return;
    }
    let alive = true;
    setLoading(true);
    const { book, format, collection, tag, type } = filters;
    const ids =
      book || format || collection || tag
        ? Object.values(byId)
            .filter(
              (d) =>
                (!book || d.id === book) &&
                (!format || d.format === format) &&
                (!collection || d.collectionIds.includes(collection)) &&
                (!tag || d.tagIds.includes(tag)),
            )
            .map((d) => d.id)
        : undefined;
    api
      .search(q, 12, ids)
      .then(
        (r) =>
          alive &&
          setResults({
            documents: type ? [] : r.documents,
            content: !type || type === "text" ? r.content : [],
            highlights: !type || type === "highlight" ? r.highlights : [],
            notes: !type || type === "note" ? r.notes : [],
          }),
      )
      .catch(() => alive && setResults(null))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [q, filters, byId]);

  const go = (to: string) => {
    setOpen(false);
    navigate(to);
  };

  const goBook = (to: string, selected: string) => {
    searchOrigins.delete(key);
    searchOrigins.set(key, { query, filters, results, selected, scrollTop: list.current?.scrollTop ?? 0 });
    if (searchOrigins.size > 32) searchOrigins.delete(searchOrigins.keys().next().value!);
    leavingForBook.current = true;
    openBook(to, `search-${selected}`);
  };

  const empty = results && !results.documents.length && !results.content.length && !results.highlights.length && !results.notes.length;

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent title="Search library" wide className="overflow-hidden">
        <Command
          shouldFilter={!q}
          defaultValue={restored?.selected}
          loop
          className="flex max-h-[min(60dvh,560px)] flex-col max-md:max-h-none"
        >
          <div className="flex items-center gap-2.5 rounded-xl border border-border bg-bg px-3">
            <Search className="size-4 shrink-0 text-subtle" />
            <Command.Input
              value={query}
              onValueChange={setQuery}
              placeholder="Search books, notes and highlights…"
              className="h-12 min-w-0 flex-1 bg-transparent text-[14px] outline-none placeholder:text-subtle"
              autoFocus
            />
            {loading && <Spinner className="size-3.5 shrink-0 text-subtle" />}
            <span className="shrink-0 max-md:hidden">
              <Kbd>Esc</Kbd>
            </span>
          </div>
          {q && (
            <div className="flex flex-wrap items-center gap-2 py-2 text-[12px] max-md:px-1" onKeyDown={(event) => event.stopPropagation()}>
              <button
                type="button"
                aria-expanded={filtersExpanded}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-border px-2 md:hidden"
                onClick={() => setFiltersExpanded((value) => !value)}
              >
                <SlidersHorizontal className="size-4" />
                Filters{activeCount ? ` (${activeCount})` : ""}
              </button>
              <div className={cn("contents", !filtersExpanded && "max-md:hidden")}>
                {(
                  [
                    ["book", "Book", docs.map((d) => [d.id, d.title])],
                    ["format", "Format", [...new Set(docs.map((d) => d.format))].map((f) => [f, FORMAT_LABEL[f]])],
                    ["collection", "Collection", collections.map((c) => [c.id, c.name])],
                    ["tag", "Tag", tags.map((t) => [t.id, t.name])],
                    [
                      "type",
                      "Result type",
                      [
                        ["text", "Text"],
                        ["highlight", "Highlight"],
                        ["note", "Note"],
                      ],
                    ],
                  ] as const
                ).map(([key, label, options]) => (
                  <select
                    key={key}
                    aria-label={label}
                    value={filters[key]}
                    onChange={(e) => setFilters({ ...filters, [key]: e.target.value })}
                    className={cn(fieldBase, "h-9 w-auto max-w-36 px-2 text-[12px] max-md:h-auto max-md:text-[12px]")}
                  >
                    <option value="">{label}</option>
                    {options.map(([id, name]) => (
                      <option key={id} value={id}>
                        {name}
                      </option>
                    ))}
                  </select>
                ))}
              </div>
              <button
                type="button"
                className={cn("max-md:min-h-[44px]", !activeCount && "max-md:hidden")}
                onClick={() => setFilters(noFilters)}
              >
                Clear filters
              </button>
              {results && (
                <bdi dir="auto" className="text-muted">
                  {Object.values(results).reduce((n, rows) => n + rows.length, 0)} shown
                </bdi>
              )}
              {docs.some((d) => d.format === "pdf" && !d.textIndexed && (!filters.book || d.id === filters.book)) && (
                <p className="w-full text-muted">Some PDF text is not indexed yet. Check Activity for details.</p>
              )}
            </div>
          )}
          <Command.List ref={setList} className="min-h-0 flex-1 overflow-y-auto p-1.5 max-md:pt-0 max-md:flex-none max-md:max-h-[50dvh]">
            {!q && (
              <>
                <Command.Group heading="Go to" className={groupCls}>
                  {[
                    { label: "Dashboard", to: "/", icon: LayoutDashboard },
                    { label: "My Library", to: "/library", icon: Library },
                    { label: "Currently Reading", to: "/reading", icon: BookOpen },
                    { label: "Collections", to: "/collections", icon: Layers },
                    { label: "Notes & Highlights", to: "/notes", icon: Highlighter },
                    ...(assistantEnabled ? [{ label: "Built-in Assistant", to: "/assistant", icon: Sparkles }] : []),
                    { label: "Statistics", to: "/stats", icon: ChartColumn },
                    { label: "Settings", to: "/settings", icon: Settings },
                  ].map((n) => (
                    <Command.Item key={n.to} value={n.label} onSelect={() => go(n.to)} className={cn(itemCls, "items-center")}>
                      <n.icon className="size-4 text-subtle" />
                      {n.label}
                    </Command.Item>
                  ))}
                </Command.Group>
                <Command.Group heading="Actions" className={groupCls}>
                  <Command.Item
                    value="Import documents"
                    onSelect={() => {
                      setOpen(false);
                      void pickAndImportFiles();
                    }}
                    className={cn(itemCls, "items-center")}
                  >
                    <Upload className="size-4 text-subtle" /> Import documents…
                  </Command.Item>
                  <Command.Item value="New note" onSelect={() => go("/notes?new=1")} className={cn(itemCls, "items-center")}>
                    <StickyNote className="size-4 text-subtle" /> New note
                  </Command.Item>
                  <Command.Item
                    value="Send feedback"
                    keywords={["bug", "report", "contact", "email", "idea", "problem"]}
                    onSelect={() => {
                      setOpen(false);
                      openFeedback();
                    }}
                    className={cn(itemCls, "items-center")}
                  >
                    <MessageSquareHeart className="size-4 text-subtle" /> Send feedback…
                  </Command.Item>
                </Command.Group>
              </>
            )}
            {q && assistantEnabled && ASSISTANT_QUERY.test(q) && (
              <Command.Group heading="Built-in Assistant" className={groupCls}>
                <Command.Item
                  value={`assistant-${q}`}
                  onSelect={() => go(`/assistant?q=${encodeURIComponent(q)}`)}
                  className={cn(itemCls, "items-center")}
                >
                  <Sparkles className="size-4 text-accent" />
                  <span className="truncate">
                    Ask Built-in Assistant: “<bdi dir="auto">{q}</bdi>”
                  </span>
                </Command.Item>
              </Command.Group>
            )}
            {q && FEEDBACK_QUERY.test(q) && (
              <Command.Group heading="Actions" className={groupCls}>
                <Command.Item
                  value="Send feedback"
                  onSelect={() => {
                    setOpen(false);
                    openFeedback();
                  }}
                  className={cn(itemCls, "items-center")}
                >
                  <MessageSquareHeart className="size-4 text-subtle" /> Send feedback…
                </Command.Item>
              </Command.Group>
            )}
            {q && empty && !loading && (
              <div className="px-4 py-10 text-center text-[13px] text-muted">
                No results for “{q}”.
                <p className="mt-1 text-[12px] text-subtle">PDF text becomes searchable after it finishes indexing.</p>
              </div>
            )}
            {results && results.documents.length > 0 && (
              <Command.Group heading="Documents" className={groupCls}>
                {results.documents.map((d) => (
                  <Command.Item
                    key={d.id}
                    value={`doc-${d.id}`}
                    onSelect={() => goBook(`/read/${d.id}`, `doc-${d.id}`)}
                    className={itemCls}
                  >
                    <BookTransitionCover source={`search-doc-${d.id}`} doc={d} className={coverCls} small />
                    <div className="min-w-0">
                      <div className="truncate font-medium">
                        <bdi dir="auto">{d.title}</bdi>
                      </div>
                      <div className="truncate text-[12px] text-muted">
                        <bdi dir="auto">{d.author || "Unknown author"}</bdi> · {FORMAT_LABEL[d.format]}
                      </div>
                    </div>
                  </Command.Item>
                ))}
              </Command.Group>
            )}
            {results && results.content.length > 0 && (
              <Command.Group heading="In documents" className={groupCls}>
                {results.content.map((h, i) => (
                  <Command.Item
                    key={`${h.documentId}-${h.locator}-${i}`}
                    value={`content-${i}`}
                    onSelect={() =>
                      goBook(`/read/${h.documentId}?loc=${encodeURIComponent(h.locator)}&q=${encodeURIComponent(q)}`, `content-${i}`)
                    }
                    className={itemCls}
                  >
                    {byId[h.documentId] ? (
                      <BookTransitionCover source={`search-content-${i}`} doc={byId[h.documentId]} className={coverCls} small />
                    ) : (
                      <FileText className="mt-0.5 size-4 shrink-0 text-subtle" />
                    )}
                    <div className="min-w-0">
                      <div className="truncate text-[13px] font-medium">
                        <bdi dir="auto">{h.documentTitle}</bdi>
                        <span className="font-normal text-subtle">
                          {" "}
                          · {h.label ?? (byId[h.documentId]?.format === "pdf" ? `Page ${h.locator}` : "Text")}
                        </span>
                      </div>
                      <Snippet text={h.snippet} />
                    </div>
                  </Command.Item>
                ))}
              </Command.Group>
            )}
            {results && results.highlights.length > 0 && (
              <Command.Group heading="Highlights" className={groupCls}>
                {results.highlights.map((h) => (
                  <Command.Item
                    key={h.id}
                    value={`hl-${h.id}`}
                    onSelect={() => goBook(`/read/${h.documentId}?hl=${h.id}`, `hl-${h.id}`)}
                    className={itemCls}
                  >
                    <div className="flex shrink-0 gap-1">
                      <span className="mt-1 h-4 w-1 rounded-full" style={{ background: swatchOf(h.color) }} />
                      {byId[h.documentId] && (
                        <BookTransitionCover source={`search-hl-${h.id}`} doc={byId[h.documentId]} className={coverCls} small />
                      )}
                    </div>
                    <div className="min-w-0">
                      <div className="truncate text-[13px] font-medium">
                        <bdi dir="auto">{h.documentTitle}</bdi>
                        {h.label && (
                          <span className="font-normal text-subtle">
                            {" "}
                            · <bdi dir="auto">{h.label}</bdi>
                          </span>
                        )}
                      </div>
                      <Snippet text={h.snippet} />
                    </div>
                  </Command.Item>
                ))}
              </Command.Group>
            )}
            {results && results.notes.length > 0 && (
              <Command.Group heading="Notes" className={groupCls}>
                {results.notes.map((n) => (
                  <Command.Item key={n.id} value={`note-${n.id}`} onSelect={() => go(`/notes?note=${n.id}`)} className={itemCls}>
                    <StickyNote className="mt-0.5 size-4 shrink-0 text-subtle" />
                    <div className="min-w-0">
                      <div className="truncate text-[13px] font-medium">
                        <bdi dir="auto">{n.title || "Untitled note"}</bdi>
                        {n.documentTitle && (
                          <span className="font-normal text-subtle">
                            {" "}
                            · <bdi dir="auto">{n.documentTitle}</bdi>
                          </span>
                        )}
                      </div>
                      <Snippet text={n.snippet} />
                    </div>
                  </Command.Item>
                ))}
              </Command.Group>
            )}
          </Command.List>
        </Command>
      </DialogContent>
    </Dialog>
  );
}
