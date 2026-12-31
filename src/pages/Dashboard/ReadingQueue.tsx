import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import {
  ArrowUpToLine,
  BookOpen,
  ChevronDown,
  ChevronUp,
  CloudDownload,
  GripVertical,
  ListOrdered,
  MoreHorizontal,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import { useSettings } from "@/stores/settings";
import { useLibrary } from "@/stores/library";
import { RemoteBookBadge, useRemoteBookState } from "@/features/sync/RemoteBookBadge";
import { Button, IconButton, Input, Progress, ResponsivePopover } from "@/components/ui";
import { Picker } from "@/components/ui/Picker";
import { usePhoneLayout } from "@/components/ui/Sheet";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import { BookTransitionCover, DocumentCover, useOpenBook } from "@/components/library/DocumentCover";
import { cn } from "@/utils";
import type { Document } from "@/types";
import { canQueue, moveInQueue, pruneQueue, restoreInQueue } from "./queueOrder";
import { Section } from "./Section";
import { useSortableRows } from "./useSortableRows";

/** Rows shown before the list folds, so a long queue doesn't push the rest of the dashboard away. */
const FOLDED_ROWS = 5;
const SOURCE = "dashboard-queue";

/** The order as it is now: a drag or an Undo can finish long after the render it started in. */
const savedOrder = () => useSettings.getState().values["library.queue"];

export function ReadingQueue() {
  const docs = useLibrary((s) => s.documents);
  const order = useSettings((s) => s.values["library.queue"]);
  const set = useSettings((s) => s.set);
  const phone = usePhoneLayout();
  const [expanded, setExpanded] = useState(false);
  const [announcement, setAnnouncement] = useState("");

  const eligible = useMemo(() => docs.filter(canQueue), [docs]);
  const byId = new Map(eligible.map((d) => [d.id, d]));
  const queue = order.flatMap((id) => byId.get(id) ?? []);
  const rows = expanded ? queue : queue.slice(0, FOLDED_ROWS);
  const move = (id: string, index: number) => {
    const now = useLibrary.getState().documents;
    const visible = new Set(now.filter(canQueue).map((d) => d.id));
    const order = savedOrder();
    change(moveInQueue(order, visible, id, index, new Set(now.map((d) => d.id))));
    const total = order.filter((key) => visible.has(key)).length;
    setAnnouncement(`${byId.get(id)?.title} moved to position ${index + 1} of ${total}`);
  };
  const { list, capture, onPointerDown } = useSortableRows(
    rows.map((d) => d.id),
    useReducedMotion(),
    move,
  );
  const change = (ids: string[]) => {
    // A drop has already noted where the rows are.
    capture();
    set("library.queue", pruneQueue(ids, new Set(useLibrary.getState().documents.map((d) => d.id))));
  };
  const remove = (doc: Document) => {
    const index = order.indexOf(doc.id);
    change(order.filter((id) => id !== doc.id));
    toast("Removed from your queue", {
      description: doc.title,
      duration: 5000,
      classNames: { actionButton: "max-md:min-h-11 max-md:min-w-11" },
      action: {
        label: "Undo",
        onClick: () => change(restoreInQueue(savedOrder(), doc.id, index)),
      },
    });
  };

  if (!eligible.length) return null;
  const queued = new Set(order);
  const candidates = eligible.filter((d) => !queued.has(d.id));

  return (
    <Section title="Reading queue" action={<AddToQueue candidates={candidates} onAdd={(id) => change([...order, id])} />}>
      <p role="status" className="sr-only">
        {announcement}
      </p>
      {queue.length ? (
        <>
          <ol
            ref={list}
            aria-label="Reading queue"
            onPointerDown={onPointerDown}
            className="relative divide-y divide-border rounded-xl border border-border bg-surface shadow-sm"
          >
            {rows.map((doc, i) => (
              <QueueRow
                key={doc.id}
                doc={doc}
                index={i}
                last={i === queue.length - 1}
                phone={phone}
                onMove={(to) => move(doc.id, to)}
                onRemove={() => remove(doc)}
              />
            ))}
          </ol>
          {queue.length > FOLDED_ROWS && (
            <Button variant="ghost" size="sm" className="mt-2" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
              {expanded ? "Show fewer" : `Show all ${queue.length}`}
            </Button>
          )}
        </>
      ) : (
        <div className="flex items-center gap-4 rounded-xl border border-dashed border-border-strong px-5 py-5 md:px-6">
          <div className="grid size-10 shrink-0 place-items-center rounded-lg bg-accent-soft text-accent">
            <ListOrdered className="size-5" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <p className="text-[14px] font-medium">Line up what you'll read next</p>
            <p className="mt-0.5 text-[13px] text-muted">Add books in the order you want them, and the next one is always a click away.</p>
          </div>
        </div>
      )}
    </Section>
  );
}

function QueueRemoteStatus({ documentId }: { documentId: string }) {
  const remote = useRemoteBookState(documentId);
  return (
    <>
      {remote.active && remote.percent !== null && (
        <div className="mt-1.5 max-w-40">
          <Progress value={remote.percent / 100} />
        </div>
      )}
      {remote.waitingMessage && (
        <p role="status" aria-live="polite" className="mt-1 text-[12px] text-muted">
          {remote.waitingMessage}
        </p>
      )}
      {remote.error && (
        <p role="alert" className="mt-1 text-[12px] text-muted">
          {remote.error}
        </p>
      )}
    </>
  );
}

function QueueRemoteAction({ doc, next }: { doc: Document; next: boolean }) {
  const remote = useRemoteBookState(doc.id);
  if (remote.active) {
    return (
      <Button
        variant="secondary"
        size="sm"
        className="shrink-0 rounded-full max-md:size-11 max-md:px-0"
        aria-label={`Cancel download of ${doc.title}`}
        onClick={remote.cancel}
      >
        <X /> <span className="max-md:hidden">Cancel</span>
      </Button>
    );
  }
  if (!next) return null;
  return (
    <Button
      variant="primary"
      size="sm"
      className="shrink-0 rounded-full max-md:size-11 max-md:px-0"
      disabled={!remote.syncEnabled}
      aria-label={`Download ${doc.title}`}
      onClick={remote.start}
    >
      <CloudDownload /> <span className="max-md:hidden">Download</span>
    </Button>
  );
}

function QueueRow({
  doc,
  index,
  last,
  phone,
  onMove,
  onRemove,
}: {
  doc: Document;
  index: number;
  last: boolean;
  phone: boolean;
  onMove: (index: number) => void;
  onRemove: () => void;
}) {
  const openBook = useOpenBook();
  const next = index === 0;
  const started = doc.openedAt !== null && doc.progress > 0;
  const verb = started ? "Continue" : "Start";
  const path = `/read/${doc.id}`;
  return (
    <li
      data-row={doc.id}
      className={cn(
        "group relative flex min-w-0 select-none items-center gap-2 px-2 py-2.5 md:gap-3 md:px-3",
        "data-dragging:z-10 data-dragging:cursor-grabbing data-dragging:rounded-xl data-dragging:bg-surface data-dragging:shadow-lg data-dragging:ring-1 data-dragging:ring-border-strong",
        next && "rounded-t-[11px] bg-accent-soft/40",
        last && "rounded-b-[11px]",
      )}
    >
      {/* Phones drag by this handle only. The row's menu and the move buttons do the same without dragging. */}
      <span
        aria-hidden="true"
        data-drag-handle
        className="flex shrink-0 cursor-grab touch-none items-center text-subtle group-data-dragging:cursor-grabbing max-md:-my-2.5 max-md:-ms-2 max-md:min-w-11 max-md:justify-center max-md:self-stretch md:gap-3"
      >
        <GripVertical className="size-4 opacity-50 transition-opacity group-hover:opacity-100" />
        <span className="text-center text-[12px] font-medium tabular-nums max-md:min-w-3 md:w-5">{index + 1}</span>
      </span>
      <Link
        to={path}
        draggable={false}
        aria-label={`${next ? "Next: " : ""}${doc.title}${doc.author ? ", " + doc.author : ""}`}
        className="flex min-w-0 flex-1 items-center gap-3 rounded-md max-md:min-h-11"
        onClick={(e) => {
          if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
          e.preventDefault();
          openBook(path, SOURCE);
        }}
      >
        <BookTransitionCover
          source={SOURCE}
          doc={doc}
          small
          className={cn("aspect-[2/3] w-9 shrink-0 rounded-[4px] shadow-sm", doc.remoteOnly && "opacity-85")}
        />
        <div className="min-w-0 flex-1">
          {next && <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-accent">Next</div>}
          <h3 className="line-clamp-2 text-[13px] font-medium leading-snug">
            <bdi dir="auto">{doc.title}</bdi>
          </h3>
          {(doc.author || started || doc.remoteOnly) && (
            <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-2 text-[12px] text-muted">
              {doc.author && (
                <span className="min-w-0 truncate">
                  <bdi dir="auto">{doc.author}</bdi>
                </span>
              )}
              {doc.remoteOnly && <RemoteBookBadge documentId={doc.id} />}
              {started && (
                <span className="flex shrink-0 items-center gap-1.5 tabular-nums">
                  <span className="w-12 max-md:hidden" aria-hidden="true">
                    <Progress value={doc.progress} />
                  </span>
                  <bdi dir="ltr">{Math.round(doc.progress * 100)}%</bdi>
                </span>
              )}
            </div>
          )}
          {doc.remoteOnly && <QueueRemoteStatus documentId={doc.id} />}
        </div>
      </Link>
      {doc.remoteOnly ? (
        <QueueRemoteAction doc={doc} next={next} />
      ) : (
        next && (
          <Button
            variant="primary"
            size="sm"
            className="shrink-0 rounded-full max-md:size-11 max-md:px-0"
            aria-label={`${verb} reading ${doc.title}`}
            onClick={() => openBook(path, SOURCE)}
          >
            <BookOpen /> <span className="max-md:hidden">{verb}</span>
          </Button>
        )
      )}
      {phone ? (
        <Picker
          title={doc.title}
          trigger={
            <Button variant="ghost" size="icon" className="shrink-0" aria-label={`Queue options for ${doc.title}`}>
              <MoreHorizontal />
            </Button>
          }
          options={[
            ...(index > 1 ? [{ id: "top", label: "Move to top", icon: ArrowUpToLine }] : []),
            ...(index > 0 ? [{ id: "up", label: "Move up", icon: ChevronUp }] : []),
            ...(!last ? [{ id: "down", label: "Move down", icon: ChevronDown }] : []),
            { id: "remove", label: "Remove from queue", icon: Trash2, danger: true },
          ]}
          onChange={(action) => {
            if (action === "remove") onRemove();
            else onMove(action === "top" ? 0 : action === "up" ? index - 1 : index + 1);
          }}
        />
      ) : (
        <div className="flex shrink-0 items-center opacity-60 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
          <IconButton
            label="Move up"
            aria-label={`Move up ${doc.title}`}
            size="icon-sm"
            disabled={index === 0}
            onClick={() => onMove(index - 1)}
          >
            <ChevronUp />
          </IconButton>
          <IconButton
            label="Move down"
            aria-label={`Move down ${doc.title}`}
            size="icon-sm"
            disabled={last}
            onClick={() => onMove(index + 1)}
          >
            <ChevronDown />
          </IconButton>
          <IconButton label="Remove from queue" aria-label={`Remove ${doc.title} from queue`} size="icon-sm" onClick={onRemove}>
            <X />
          </IconButton>
        </div>
      )}
    </li>
  );
}

function AddToQueue({ candidates, onAdd }: { candidates: Document[]; onAdd: (id: string) => void }) {
  const phone = usePhoneLayout();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const needle = query.trim().toLocaleLowerCase();
  const sorted = useMemo(
    // Books already underway first, then the newest additions.
    () => [...candidates].sort((a, b) => Number(b.status === "reading") - Number(a.status === "reading") || b.addedAt - a.addedAt),
    [candidates],
  );
  const matches = needle
    ? sorted.filter((d) => d.title.toLocaleLowerCase().includes(needle) || d.author?.toLocaleLowerCase().includes(needle))
    : sorted;
  return (
    <ResponsivePopover
      title="Add to reading queue"
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery("");
      }}
      align="end"
      className="w-[min(22rem,90vw)] p-2"
      sheetClassName="mx-auto max-w-xl"
      trigger={
        <Button size="sm" variant="secondary" aria-label="Add to reading queue">
          <Plus /> Queue a book
        </Button>
      }
    >
      {candidates.length ? (
        <div className="flex flex-col gap-1">
          {candidates.length > 6 && (
            <Input
              type="search"
              aria-label="Search books to queue"
              placeholder="Search by title or author…"
              dir="auto"
              autoFocus={!phone}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="mb-1"
            />
          )}
          <ul className="max-h-80 overflow-y-auto overscroll-contain max-md:max-h-none">
            {matches.map((d) => (
              <li key={d.id}>
                <button
                  type="button"
                  onClick={() => onAdd(d.id)}
                  aria-label={`Add ${d.title} to queue`}
                  className="flex w-full min-w-0 items-center gap-3 rounded-lg px-2 py-1.5 text-start hover:bg-bg-subtle focus-visible:bg-bg-subtle focus-visible:outline-none max-md:min-h-12"
                >
                  <DocumentCover doc={d} small className="aspect-[2/3] w-7 shrink-0 rounded-[3px] shadow-sm" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-medium">
                      <bdi dir="auto">{d.title}</bdi>
                    </span>
                    {d.author && (
                      <span className="block truncate text-[12px] text-muted">
                        <bdi dir="auto">{d.author}</bdi>
                      </span>
                    )}
                  </span>
                  <Plus className="size-4 shrink-0 text-muted" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
          {!matches.length && (
            <p role="status" className="px-2 py-4 text-center text-[13px] text-muted">
              No books match “{query.trim()}”.
            </p>
          )}
        </div>
      ) : (
        <p role="status" className="px-2 py-4 text-center text-[13px] text-muted">
          Every unread and in-progress book is already in your queue.
        </p>
      )}
    </ResponsivePopover>
  );
}
