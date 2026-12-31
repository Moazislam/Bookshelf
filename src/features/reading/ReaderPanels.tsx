import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { BookmarkPlus, ChevronDown, Pencil, Plus, ScanText, Search, StickyNote, Trash, X } from "lucide-react";
import { toast } from "sonner";
import { api, errorMessage } from "@/services/api";
import { needsOcr, useOcr } from "@/services/ocr";
import { useReader, HIGHLIGHT_COLORS, isCustomColor, swatchOf, type TocItem } from "./store";
import { jumpToHighlight } from "./AnnotationPopovers";
import { deleteReaderBookmark, deleteReaderHighlight, deleteReaderNote, useVisibleReaderItems } from "./readerDeletion";
import { fitPanelWidths, maxPanelWidth, PANEL_MIN } from "./readerLayout";
import { PdfThumbnails } from "./engines/PdfEngine";
import { ComicThumbnails } from "./engines/ComicEngine";
import { Button, DialogClose, EmptyState, Input, Progress, Spinner } from "@/components/ui";
import { Sheet, usePhoneLayout } from "@/components/ui/Sheet";
import { NoteEditor } from "@/components/notes/NoteEditor";
import { TagChip } from "@/components/library/TagPicker";
import { useDocDialogs } from "@/components/library/DocumentDialogs";
import { useLibrary } from "@/stores/library";
import { useSync } from "@/stores/sync";
import { useDebouncedValue } from "@/hooks";
import { BackPriority, useBackHandler } from "@/hooks/useBackHandler";
import { cn, formatBytes, formatDate, FORMAT_LABEL, relativeTime, snippetParts, STATUS_LABEL } from "@/utils";
import type { ContentHit, HighlightColor, Note } from "@/types";

const PptxThumbnails = lazy(() => import("./engines/pptx/PptxThumbnails"));

// ---------------------------------------------------------------------------
// Resizable side panel
// ---------------------------------------------------------------------------

type PanelSide = "left" | "right";
type PanelWidth = { width: number; maxWidth: number; onResize: (width: number, done: boolean) => void };
type SidePanelProps = { side: PanelSide; open: boolean; onClose: () => void; children: React.ReactNode } & PanelWidth;

const panelTitles = { left: "Navigate document", right: "Document details" };
const widthKeys = { left: "bookshelf.reader.leftWidth", right: "bookshelf.reader.rightWidth" };
const defaultWidths = { left: 280, right: 340 };

function storedWidth(side: PanelSide) {
  try {
    return Number(localStorage.getItem(widthKeys[side])) || defaultWidths[side];
  } catch {
    return defaultWidths[side];
  }
}

/**
 * Desktop panel widths, budgeted together against the reader row so the book keeps its
 * minimum width. The remembered widths stay untouched: they come back when the window grows.
 */
export function useSidePanelWidths(leftOpen: boolean, rightOpen: boolean) {
  const [requested, setRequested] = useState(() => ({ left: storedWidth("left"), right: storedWidth("right") }));
  const [available, setAvailable] = useState(Infinity);
  const rowRef = useCallback((row: HTMLDivElement | null) => {
    if (!row) return;
    // Measure before the first paint, then follow window and layout changes.
    setAvailable(row.clientWidth);
    const observer = new ResizeObserver(() => setAvailable(row.clientWidth));
    observer.observe(row);
    return () => observer.disconnect();
  }, []);
  // A closing panel keeps the width it had while open for its exit animation.
  const left = fitPanelWidths(available, requested.left, rightOpen ? requested.right : 0).left;
  const right = fitPanelWidths(available, leftOpen ? requested.left : 0, requested.right).right;
  const panel = (side: PanelSide, width: number, other: number): PanelWidth => ({
    width,
    maxWidth: maxPanelWidth(available, other),
    onResize: (next, done) => {
      setRequested((current) => ({ ...current, [side]: next }));
      if (!done) return;
      try {
        localStorage.setItem(widthKeys[side], String(next));
      } catch {
        /* ignore */
      }
    },
  });
  return { rowRef, left: panel("left", left, rightOpen ? right : 0), right: panel("right", right, leftOpen ? left : 0) };
}

export function SidePanel(props: SidePanelProps) {
  const phone = usePhoneLayout();
  if (!phone) return <DesktopSidePanel {...props} />;
  return (
    <Sheet
      open={props.open}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
      title={panelTitles[props.side]}
      backPriority={BackPriority.readerPanel}
      className="h-[min(35rem,80vh)] supports-[height:100dvh]:h-[min(35rem,80dvh)]"
      bodyClassName="flex flex-1 flex-col overflow-hidden"
    >
      {props.children}
    </Sheet>
  );
}

function DesktopSidePanel({ side, open, onClose, children, width, maxWidth, onResize }: SidePanelProps) {
  const [present, setPresent] = useState(open);
  if (open && !present) setPresent(true);
  useBackHandler(open, onClose, BackPriority.readerPanel);
  const onPointerDown = (e: React.PointerEvent) => {
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    const startX = e.clientX,
      startW = width;
    // The "left" panel sits at the start edge, so in RTL it is on the right and grows leftwards.
    const rtl = getComputedStyle(e.currentTarget).direction === "rtl";
    const growth = (side === "left") !== rtl ? 1 : -1;
    let last = width;
    const move = (ev: PointerEvent) => {
      const d = (ev.clientX - startX) * growth;
      last = Math.min(maxWidth, Math.max(PANEL_MIN, startW + d));
      onResize(last, false);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      onResize(last, true);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  if (!present && !open) return null;
  return (
    <aside
      aria-label={panelTitles[side]}
      inert={!open}
      className={cn(
        "flex h-full shrink-0 flex-col bg-sidebar",
        side === "left" ? "border-e border-border" : "border-s border-border",
        // Release the reader's layout space before the closing panel animates over it.
        open
          ? "relative animate-[reader-panel-in_var(--motion-normal)_var(--motion-ease)]"
          : "pointer-events-none absolute inset-y-0 z-10 animate-[reader-panel-out_var(--motion-fast)_var(--motion-ease)_forwards]",
        !open && (side === "left" ? "start-0" : "end-0"),
      )}
      style={{ width, "--reader-panel-offset": side === "left" ? "-16px" : "16px" } as CSSProperties}
      onAnimationEnd={(event) => {
        if (!open && event.target === event.currentTarget && event.animationName === "reader-panel-out") setPresent(false);
      }}
    >
      {children}
      <div
        onPointerDown={onPointerDown}
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize panel"
        className={cn(
          "absolute inset-y-0 z-10 w-1.5 cursor-col-resize hover:bg-accent/30 active:bg-accent/40",
          side === "left" ? "-end-[3px]" : "-start-[3px]",
        )}
      />
    </aside>
  );
}

function PanelTabs<T extends string>({
  value,
  onChange,
  tabs,
}: {
  value: T;
  onChange: (v: T) => void;
  tabs: { value: T; label: string; count?: number }[];
}) {
  return (
    <div className="shrink-0 overflow-x-auto border-b border-border [scrollbar-width:none]">
      {/* pb-1 and px-1.5: the scroller clips the 4px focus outline of the tabs at its edges. */}
      <div className="relative flex w-full flex-wrap items-center gap-0.5 px-1.5 pb-1 pt-2 align-top">
        {tabs.map((t) => (
          <button
            key={t.value}
            aria-pressed={value === t.value}
            onClick={() => onChange(t.value)}
            className={cn(
              "relative h-11 shrink-0 rounded-t-md px-2 text-[13px] font-medium max-md:active:bg-bg-subtle md:h-8",
              value === t.value ? "text-fg shadow-[inset_0_-2px_var(--accent)]" : "text-subtle hover:text-muted",
            )}
          >
            {t.label}
            {t.count ? (
              <span className="ms-1.5 text-[11px] text-subtle">
                <bdi dir="ltr">{t.count}</bdi>
              </span>
            ) : null}
          </button>
        ))}
      </div>
    </div>
  );
}

function PanelDeleteButton({ label, onClick, className }: { label: string; onClick: () => void; className?: string }) {
  const phone = usePhoneLayout();
  const button = (
    <Button variant="ghost" size="icon-sm" aria-label={label} onClick={onClick} className={cn("hover:text-danger", className)}>
      <Trash />
    </Button>
  );
  // The modal sheet traps focus, so close it before the reader offers Undo outside it.
  return phone ? <DialogClose asChild>{button}</DialogClose> : button;
}

// ---------------------------------------------------------------------------
// Left panel: contents, pages, bookmarks, search
// ---------------------------------------------------------------------------

function TocTree({ items, depth, current }: { items: TocItem[]; depth: number; current?: string }) {
  const engine = useReader((s) => s.engine);
  return (
    <ul>
      {items.map((it, i) => (
        <TocNode key={i} item={it} depth={depth} engine={engine} current={current} />
      ))}
    </ul>
  );
}

function TocNode({
  item,
  depth,
  engine,
  current,
}: {
  item: TocItem;
  depth: number;
  engine: ReturnType<typeof useReader.getState>["engine"];
  current?: string;
}) {
  const [open, setOpen] = useState(depth < 1);
  const isCurrent = current && item.label.trim() === current.trim();
  return (
    <li>
      <div
        className={cn("group flex items-center rounded-md hover:bg-bg-subtle", isCurrent && "bg-accent-soft")}
        style={{ paddingInlineStart: 6 + depth * 12 }}
      >
        {item.children.length ? (
          <button
            onClick={() => setOpen(!open)}
            className="grid size-5 shrink-0 place-items-center text-subtle"
            aria-label={open ? "Collapse" : "Expand"}
          >
            <ChevronDown className={cn("size-3 transition-transform", !open && "-rotate-90 rtl:rotate-90")} />
          </button>
        ) : (
          <span className="w-5 shrink-0" />
        )}
        <button
          disabled={!item.locator}
          onClick={() => item.locator && engine?.goTo(item.locator)}
          className={cn(
            "min-w-0 flex-1 truncate py-1.5 pe-2 text-start text-[13px]",
            isCurrent ? "font-medium text-fg" : "text-muted group-hover:text-fg",
            !item.locator && "opacity-50",
          )}
          title={item.label}
        >
          <bdi dir="auto">{item.label}</bdi>
        </button>
      </div>
      {open && item.children.length > 0 && <TocTree items={item.children} depth={depth + 1} current={current} />}
    </li>
  );
}

function BookmarksTab() {
  const doc = useReader((s) => s.doc)!;
  const bookmarks = useReader((s) => s.bookmarks);
  const engine = useReader((s) => s.engine);
  const set = useReader((s) => s.set);
  const [editing, setEditing] = useState<string | null>(null);
  const [label, setLabel] = useState("");

  const add = async () => {
    const t = engine?.bookmarkTarget();
    if (!t) return;
    try {
      const b = await api.createBookmark({ documentId: doc.id, locator: t.locator, label: t.label, sortKey: t.sortKey });
      const reader = useReader.getState();
      if (reader.doc?.id === doc.id) set({ bookmarks: [...reader.bookmarks, b].sort((a, c) => a.sortKey - c.sortKey) });
    } catch (e) {
      toast.error("Could not add bookmark", { description: errorMessage(e) });
    }
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="p-3">
        <Button className="w-full" onClick={add}>
          <BookmarkPlus /> Bookmark this location
        </Button>
      </div>
      {bookmarks.length === 0 ? (
        <p className="px-4 py-6 text-center text-[13px] text-subtle">
          No bookmarks yet. Press <bdi dir="ltr">Ctrl+D</bdi> to bookmark where you are.
        </p>
      ) : (
        <ul className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
          {bookmarks.map((b) => (
            <li key={b.id} className="group rounded-md px-2 py-2 hover:bg-bg-subtle">
              {editing === b.id ? (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    try {
                      const updated = await api.updateBookmark(b.id, label);
                      const reader = useReader.getState();
                      if (reader.doc?.id === doc.id) set({ bookmarks: reader.bookmarks.map((x) => (x.id === b.id ? updated : x)) });
                      setEditing(null);
                    } catch (error) {
                      toast.error("Could not rename bookmark", { description: errorMessage(error) });
                    }
                  }}
                >
                  <Input
                    autoFocus
                    dir="auto"
                    value={label}
                    onChange={(e) => setLabel(e.target.value)}
                    onBlur={() => setEditing(null)}
                    className="h-7 text-[13px]"
                  />
                </form>
              ) : (
                <div className="flex items-start gap-2">
                  <button className="min-w-0 flex-1 text-start" onClick={() => engine?.goTo(b.locator)}>
                    <div className="line-clamp-2 text-[13px] font-medium">
                      <bdi dir="auto">{b.label}</bdi>
                    </div>
                    <div className="text-[11px] text-subtle">{relativeTime(b.createdAt)}</div>
                  </button>
                  <div className="flex md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100">
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label="Rename"
                      onClick={() => {
                        setEditing(b.id);
                        setLabel(b.label);
                      }}
                    >
                      <Pencil />
                    </Button>
                    <PanelDeleteButton label="Delete bookmark" onClick={() => deleteReaderBookmark(b)} />
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function SearchTab({ onPickSearchResult }: { onPickSearchResult?: () => void }) {
  const doc = useReader((s) => s.doc)!;
  const engine = useReader((s) => s.engine);
  const findQuery = useReader((s) => s.findQuery);
  const set = useReader((s) => s.set);
  const [q, setQ] = useState(findQuery);
  const dq = useDebouncedValue(q.trim(), 220);
  const [hits, setHits] = useState<ContentHit[] | null>(null);
  const [loading, setLoading] = useState(false);
  // The library copy is refreshed when OCR finishes; the reader's copy is not.
  const libDoc = useLibrary((s) => s.byId[doc.id]) ?? doc;
  const ocrJob = useOcr((s) => s.jobs[doc.id]);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const on = () => inputRef.current?.focus();
    window.addEventListener("bookshelf:focus-find", on);
    return () => window.removeEventListener("bookshelf:focus-find", on);
  }, []);
  useEffect(() => {
    // Adopt a query set elsewhere, but keep the space typed between words: the
    // debounced copy is trimmed and would otherwise overwrite it mid-typing.
    if (doc.format !== "pdf") setQ((current) => (current.trim() === findQuery ? current : findQuery));
  }, [doc.format, findQuery]);
  useEffect(() => {
    set({ findQuery: dq });
    setHits(null);
    if (dq.length < 2) return setLoading(false);
    let alive = true;
    setLoading(true);
    api
      .searchInDocument(doc.id, dq)
      .then((h) => alive && setHits(h))
      .catch((error) => {
        if (alive) console.warn("Could not search the document index", error);
      })
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [dq, doc.id, set, libDoc.textSource]);

  const sorted = useMemo(() => {
    if (!hits) return null;
    return [...hits].sort((a, b) => (doc.format === "pdf" ? Number(a.locator) - Number(b.locator) : 0));
  }, [hits, doc.format]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="relative p-3">
        <Search className="pointer-events-none absolute start-5.5 top-1/2 size-3.5 -translate-y-1/2 text-subtle" />
        <Input
          ref={inputRef}
          autoFocus
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Find in document…"
          className="h-8 px-8"
        />
        {q && (
          <button
            className="absolute end-5 top-1/2 -translate-y-1/2 text-subtle hover:text-fg"
            onClick={() => setQ("")}
            aria-label="Clear search"
          >
            <X className="size-3.5" />
          </button>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {loading && (
          <div className="flex justify-center py-4">
            <Spinner className="text-subtle" />
          </div>
        )}
        {!doc.textIndexed && doc.format === "pdf" && (
          <p className="px-3 py-2 text-[12px] text-warning">This PDF is still being indexed — results may be incomplete.</p>
        )}
        {needsOcr(libDoc) && (
          <div className="px-3 py-4 text-center text-[13px] text-subtle">
            <p>
              {doc.format === "cbz" ? "This comic contains images only" : "This looks like a scanned book"}, so there is no text to search
              yet.
            </p>
            <Button size="sm" variant="secondary" className="mt-3" onClick={() => useOcr.getState().openDialog(doc.id)}>
              <ScanText />{" "}
              {ocrJob ? `Recognising text… ${ocrJob.total ? Math.round((ocrJob.done / ocrJob.total) * 100) : 0}%` : "Recognise text (OCR)"}
            </Button>
          </div>
        )}
        {sorted && sorted.length === 0 && !loading && (
          <p className="px-3 py-6 text-center text-[13px] text-subtle">No matches for “{dq}”.</p>
        )}
        {sorted?.map((h, i) => (
          <button
            key={i}
            onClick={() => {
              if (engine?.find && doc.format === "pdf") {
                engine.find(dq, h.locator);
                onPickSearchResult?.();
              } else engine?.goTo(h.locator);
            }}
            className="block w-full rounded-md px-2.5 py-2 text-start hover:bg-bg-subtle"
          >
            <div className="mb-0.5 text-[11px] font-medium text-subtle">
              <bdi dir="auto">{h.label ?? (doc.format === "pdf" ? `Page ${h.locator}` : "Match")}</bdi>
            </div>
            <div className="line-clamp-3 text-[13px] text-muted">
              <bdi dir="auto">
                {snippetParts(h.snippet).map((p, j) =>
                  p.hit ? (
                    <mark key={j} className="rounded-sm bg-accent-soft px-0.5 text-fg">
                      {p.text}
                    </mark>
                  ) : (
                    <span key={j}>{p.text}</span>
                  ),
                )}
              </bdi>
            </div>
          </button>
        ))}
      </div>
    </div>
  );
}

export type LeftTab = "contents" | "pages" | "bookmarks" | "search";

export function LeftPanel({
  tab,
  setTab,
  onPickSearchResult,
}: {
  tab: LeftTab;
  setTab: (t: LeftTab) => void;
  onPickSearchResult?: () => void;
}) {
  const doc = useReader((s) => s.doc)!;
  const toc = useReader((s) => s.toc);
  const bookmarks = useReader((s) => s.bookmarks);
  const location = useReader((s) => s.location);
  const engine = useReader((s) => s.engine);
  const hasPages = doc.format === "pdf" || doc.format === "cbz" || doc.format === "pptx";
  const tabs: { value: LeftTab; label: string; count?: number }[] = [
    ...(doc.format !== "cbz" && doc.format !== "pptx" ? [{ value: "contents" as const, label: "Contents" }] : []),
    ...(hasPages ? [{ value: "pages" as const, label: "Pages" }] : []),
    { value: "bookmarks", label: "Bookmarks", count: bookmarks.length },
    { value: "search", label: "Search" },
  ];
  const current = tabs.some((t) => t.value === tab) ? tab : tabs[0].value;
  return (
    <>
      <PanelTabs value={current} onChange={setTab} tabs={tabs} />
      {current === "contents" &&
        (toc.length ? (
          <div className="min-h-0 flex-1 overflow-y-auto p-2">
            <TocTree items={toc} depth={0} current={location?.label} />
          </div>
        ) : (
          <div className="p-4 text-center text-sm text-muted">
            <p>This document has no table of contents.</p>
            {doc.format === "pdf" && (
              <Button className="mt-3" onClick={() => setTab("pages")}>
                View page thumbnails
              </Button>
            )}
          </div>
        ))}
      {current === "pages" && doc.format === "pdf" && (
        <div className="min-h-0 flex-1">
          <PdfThumbnails current={location?.page ?? 1} onPick={(p) => engine?.goTo(String(p))} />
        </div>
      )}
      {current === "pages" && doc.format === "cbz" && (
        <div className="min-h-0 flex-1">
          <ComicThumbnails doc={doc} current={location?.page ?? 1} onPick={(p) => engine?.goTo(String(p))} />
        </div>
      )}
      {current === "pages" && doc.format === "pptx" && (
        <div className="min-h-0 flex-1">
          <Suspense
            fallback={
              <div className="flex justify-center p-4">
                <Spinner />
              </div>
            }
          >
            <PptxThumbnails />
          </Suspense>
        </div>
      )}
      {current === "bookmarks" && <BookmarksTab />}
      {current === "search" && <SearchTab onPickSearchResult={onPickSearchResult} />}
    </>
  );
}

// ---------------------------------------------------------------------------
// Right panel: highlights, notes, info
// ---------------------------------------------------------------------------

function HighlightsTab() {
  const highlights = useReader((s) => s.highlights);
  const doc = useReader((s) => s.doc)!;
  const [filter, setFilter] = useState<HighlightColor | "all">("all");
  const shown = filter === "all" ? highlights : highlights.filter((h) => h.color === filter);
  if (doc.format === "cbz" || doc.format === "pptx") {
    return (
      <EmptyState
        icon={StickyNote}
        title={doc.format === "pptx" ? "Slide highlights unavailable" : "No text to highlight"}
        description={
          doc.format === "pptx" ? "You can bookmark slides and add notes." : "Comics are image-only. Use bookmarks and notes instead."
        }
        className="py-10"
      />
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Many custom colours wrap onto more rows; the gaps leave room for the ring and focus outline. */}
      <div className="flex flex-wrap items-center gap-1.5 px-3 py-2.5">
        <button
          onClick={() => setFilter("all")}
          className={cn(
            "h-6 shrink-0 rounded-full px-2.5 text-[12px] font-medium",
            filter === "all" ? "bg-fg text-bg" : "text-muted hover:bg-bg-subtle",
          )}
        >
          All
        </button>
        {[...HIGHLIGHT_COLORS, ...new Set(highlights.map((h) => h.color).filter(isCustomColor))].map((c) => (
          <button
            key={c}
            onClick={() => setFilter(c)}
            aria-label={`Show ${c}`}
            className={cn("size-5 shrink-0 rounded-full border-2 border-sidebar", filter === c && "ring-2 ring-fg/40")}
            style={{ background: swatchOf(c) }}
          />
        ))}
      </div>
      {shown.length === 0 ? (
        <p className="px-5 py-8 text-center text-[13px] text-subtle">
          {highlights.length ? "No highlights in this colour." : "Select text in the document to highlight it."}
        </p>
      ) : (
        <ul className="min-h-0 flex-1 space-y-1 overflow-y-auto px-2 pb-3">
          {shown.map((h) => (
            <li key={h.id} className="group flex items-start gap-1 rounded-md hover:bg-bg-subtle focus-within:bg-bg-subtle">
              <button onClick={() => jumpToHighlight(h)} className="flex min-w-0 flex-1 gap-2.5 rounded-md px-2.5 py-2 text-start">
                <span className="mt-0.5 w-[3px] shrink-0 self-stretch rounded-full" style={{ background: swatchOf(h.color) }} />
                <span className="min-w-0 flex-1">
                  <span className="line-clamp-4 font-reading text-[13px] leading-relaxed text-fg">
                    <bdi dir="auto">{h.text}</bdi>
                  </span>
                  {h.comment && (
                    <span className="mt-1.5 block rounded-md bg-surface px-2 py-1.5 text-[12px] text-muted ring-1 ring-border">
                      <bdi dir="auto">{h.comment}</bdi>
                    </span>
                  )}
                  <span className="mt-1 block text-[11px] text-subtle">
                    {h.label && (
                      <>
                        <bdi dir="ltr">{h.label}</bdi> ·{" "}
                      </>
                    )}
                    <bdi dir="ltr">{relativeTime(h.createdAt)}</bdi>
                  </span>
                </span>
              </button>
              <PanelDeleteButton
                label="Delete highlight"
                onClick={() => deleteReaderHighlight(h)}
                className="shrink-0 md:mt-1 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100"
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function NotesTab({ openNoteId, setOpenNoteId }: { openNoteId: string | null; setOpenNoteId: (id: string | null) => void }) {
  const doc = useReader((s) => s.doc)!;
  const syncRevision = useSync((s) => s.revision);
  const [notes, setNotes] = useState<Note[] | null>(null);
  const visibleNotes = useVisibleReaderItems(notes);
  useEffect(() => {
    let alive = true;
    api
      .listNotes(doc.id)
      .then((loaded) => {
        if (alive) setNotes(loaded);
      })
      .catch((error) => {
        if (!alive) return;
        console.warn("Could not load document notes", error);
        setNotes([]);
      });
    return () => {
      alive = false;
    };
  }, [doc.id, openNoteId, syncRevision]);
  const open = visibleNotes?.find((n) => n.id === openNoteId);

  const create = async () => {
    try {
      const n = await api.createNote({ documentId: doc.id, title: "", body: "" });
      setNotes((current) => [n, ...(current ?? [])]);
      setOpenNoteId(n.id);
    } catch (error) {
      toast.error("Could not create note", { description: errorMessage(error) });
    }
  };

  if (open) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex items-center gap-2 px-3 py-2">
          <Button variant="ghost" size="sm" onClick={() => setOpenNoteId(null)}>
            <span>
              <span className="inline-block rtl:-scale-x-100" aria-hidden="true">
                ←
              </span>{" "}
              All notes
            </span>
          </Button>
          <PanelDeleteButton
            className="ms-auto"
            label="Delete note"
            onClick={() => {
              deleteReaderNote(open.id);
              setOpenNoteId(null);
            }}
          />
        </div>
        {open.highlightText && (
          <blockquote className="mx-3 mb-2 border-s-2 border-accent ps-3 font-reading text-[13px] italic text-muted line-clamp-4">
            <bdi dir="auto">{open.highlightText}</bdi>
          </blockquote>
        )}
        <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-4">
          <NoteEditor
            key={open.id}
            note={open}
            compact
            autoFocus
            onSaved={(n) => setNotes((ns) => ns?.map((x) => (x.id === n.id ? n : x)) ?? ns)}
          />
        </div>
      </div>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="p-3">
        <Button className="w-full" onClick={create}>
          <Plus /> New note
        </Button>
      </div>
      {visibleNotes === null ? (
        <div className="flex justify-center py-6">
          <Spinner className="text-subtle" />
        </div>
      ) : visibleNotes.length === 0 ? (
        <p className="px-5 py-6 text-center text-[13px] text-subtle">
          Notes you write about this document live here and in your Notes workspace.
        </p>
      ) : (
        <ul className="min-h-0 flex-1 space-y-1 overflow-y-auto px-2 pb-3">
          {visibleNotes.map((n) => (
            <li key={n.id}>
              <button onClick={() => setOpenNoteId(n.id)} className="w-full rounded-md px-2.5 py-2 text-start hover:bg-bg-subtle">
                <div className="truncate text-[13px] font-medium">
                  <bdi dir="auto">{n.title || "Untitled note"}</bdi>
                </div>
                <div className="line-clamp-2 text-[12px] text-muted">
                  <bdi dir="auto">{n.body.replace(/[#>*_`\-[\]]/g, "").slice(0, 160) || "Empty"}</bdi>
                </div>
                <div className="mt-0.5 text-[11px] text-subtle">{relativeTime(n.updatedAt)}</div>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function InfoTab() {
  const doc = useReader((s) => s.doc)!;
  const live = useLibrary((s) => s.byId[doc.id]) ?? doc;
  const tags = useLibrary((s) => s.tags);
  const collections = useLibrary((s) => s.collections);
  const location = useReader((s) => s.location);
  const openEdit = useDocDialogs((s) => s.openEdit);
  const rows: [string, React.ReactNode][] = [
    ["Author", live.author || "Unknown"],
    ["Format", FORMAT_LABEL[live.format]],
    ["Status", STATUS_LABEL[live.status]],
    [live.format === "epub" ? "Sections" : "Pages", live.pageCount ?? "—"],
    ["Size", <bdi dir="ltr">{formatBytes(live.fileSize)}</bdi>],
    ["Publisher", live.publisher || "—"],
    ["Published", live.published || "—"],
    ["Added", formatDate(live.addedAt)],
    ["Last opened", relativeTime(live.openedAt)],
  ];
  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-4">
      <h3 className="font-serif text-[18px] font-medium leading-snug">
        <bdi dir="auto">{live.title}</bdi>
      </h3>
      <div className="mt-3">
        <div className="mb-1 flex justify-between text-[12px] text-subtle">
          <span>Progress</span>
          <span dir="ltr">{Math.round((location?.progress ?? live.progress) * 100)}%</span>
        </div>
        <Progress value={location?.progress ?? live.progress} />
      </div>
      {live.description && (
        <p className="mt-4 text-[13px] leading-relaxed text-muted">
          <bdi dir="auto">{live.description}</bdi>
        </p>
      )}
      <dl className="mt-4 divide-y divide-border text-[13px]">
        {rows.map(([k, v]) => (
          <div key={k} className="flex justify-between gap-4 py-1.5">
            <dt className="text-subtle">{k}</dt>
            <dd className="truncate text-end">{v}</dd>
          </div>
        ))}
      </dl>
      {live.tagIds.length > 0 && (
        <div className="mt-4 flex flex-wrap gap-1.5">
          {live.tagIds.map((id) => {
            const t = tags.find((x) => x.id === id);
            return t ? <TagChip key={id} name={t.name} color={t.color} /> : null;
          })}
        </div>
      )}
      {live.collectionIds.length > 0 && (
        <p className="mt-3 text-[12px] text-muted">
          In{" "}
          {live.collectionIds
            .map((id) => collections.find((c) => c.id === id)?.name)
            .filter(Boolean)
            .join(", ")}
        </p>
      )}
      <p className="selectable mt-4 break-all text-[11px] text-subtle">
        <bdi dir="ltr">{live.path}</bdi>
      </p>
      <Button className="mt-4 w-full" onClick={() => openEdit(live.id)}>
        <Pencil /> Edit details
      </Button>
    </div>
  );
}

export type RightTab = "highlights" | "notes" | "info";

export function RightPanel({
  tab,
  setTab,
  openNoteId,
  setOpenNoteId,
}: {
  tab: RightTab;
  setTab: (t: RightTab) => void;
  openNoteId: string | null;
  setOpenNoteId: (id: string | null) => void;
}) {
  const count = useReader((s) => s.highlights.length);
  return (
    <>
      <PanelTabs
        value={tab}
        onChange={setTab}
        tabs={[
          { value: "highlights", label: "Highlights", count },
          { value: "notes", label: "Notes" },
          { value: "info", label: "Info" },
        ]}
      />
      {tab === "highlights" && <HighlightsTab />}
      {tab === "notes" && <NotesTab openNoteId={openNoteId} setOpenNoteId={setOpenNoteId} />}
      {tab === "info" && <InfoTab />}
    </>
  );
}
