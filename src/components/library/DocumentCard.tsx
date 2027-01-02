import { useUI } from "@/stores/ui";
import { memo } from "react";
import { Check, CloudDownload, Star, Unlink, X } from "lucide-react";
import { Button, Progress } from "@/components/ui";
import { RemoteBookBadge, useRemoteBookState } from "@/features/sync/RemoteBookBadge";
import { BookTransitionCover, useOpenBook } from "./DocumentCover";
import { DocumentMenu } from "./DocumentMenu";
import { relinkDocument } from "@/features/documents/actions";
import { isMobile } from "@/services/api";
import { cn, formatBytes, FORMAT_LABEL, relativeTime, STATUS_LABEL } from "@/utils";
import type { Document } from "@/types";

function TextState({ id, compact = false }: { id: string; compact?: boolean }) {
  const error = useUI((s) => s.tasks["pdf-error-" + id]);
  const ocr = useUI((s) => s.tasks["ocr-" + id]);
  if (!error)
    return ocr && ocr.status !== "done" ? (
      <span title={ocr.detail} className={cn("block text-xs text-muted", compact ? "max-w-[40%] truncate" : "break-words")}>
        {ocr.label} · {ocr.detail}
      </span>
    ) : null;
  return (
    <button
      type="button"
      title={error.detail}
      className="relative z-10 block shrink-0 break-words text-start text-xs text-danger"
      onClick={(e) => {
        e.stopPropagation();
        error.retry?.();
      }}
    >
      {compact ? "Retry" : `Text not ready \u2014 ${error.detail} \u00b7 Retry`}
    </button>
  );
}

export function StatusDot({ status }: { status: Document["status"] }) {
  const color = {
    unread: "bg-border-strong",
    reading: "bg-accent",
    completed: "bg-success",
    on_hold: "bg-warning",
    abandoned: "bg-subtle",
  }[status];
  return <span className={cn("inline-block size-1.5 shrink-0 rounded-full", color)} />;
}

interface CardProps {
  doc: Document;
  selected: boolean;
  selecting: boolean;
  onSelect: (id: string, e: React.MouseEvent) => void;
}

// Shared by the list header and rows so their tracks always line up. `compact` (measured list
// width, which already accounts for the sidebar) drops the optional columns and keeps the More button.
export const documentListColumns = (compact: boolean) =>
  cn(
    compact
      ? "grid-cols-[28px_minmax(0,1fr)_32px] [&>*:nth-child(n+3):nth-child(-n+7)]:hidden"
      : "grid-cols-[28px_minmax(0,3fr)_minmax(0,1.6fr)_80px_110px_110px_80px_32px]",
    "max-md:grid-cols-[44px_minmax(0,1fr)_44px] max-md:[&>*:nth-child(n+3):nth-child(-n+7)]:hidden",
  );

function useDocumentActivation({ doc, selected, selecting, onSelect }: CardProps, source: "library-grid" | "library-list") {
  const openBook = useOpenBook();
  const activate = (e: React.MouseEvent) => {
    if (!e.currentTarget.contains(e.target as Node)) return;
    if (selecting || e.ctrlKey || e.metaKey || e.shiftKey) return onSelect(doc.id, e);
    if (!doc.remoteOnly && doc.missing) return void relinkDocument(doc);
    // TalkBack activates the focused title with a mouse click in Android WebView.
    const mobileMouse = isMobile() && e.nativeEvent instanceof PointerEvent && e.nativeEvent.pointerType === "mouse";
    const restoreFocus =
      (e.detail === 0 || mobileMouse) && e.target instanceof Element && e.target.closest("[data-book-target]") === document.activeElement;
    openBook(`/read/${doc.id}`, source, restoreFocus ? doc.id : undefined);
  };
  const action = selecting ? (selected ? "Deselect" : "Select") : doc.remoteOnly ? "Open" : doc.missing ? "Locate" : "Open";
  return { activate, label: action + " " + doc.title };
}

function RemoteCardControls({ documentId }: { documentId: string }) {
  const remote = useRemoteBookState(documentId);
  return (
    <div className="mt-1.5 space-y-1" onClick={(e) => e.stopPropagation()}>
      {remote.active ? (
        <div className="space-y-1">
          {remote.percent !== null && <Progress value={remote.percent / 100} />}
          {remote.waitingMessage && (
            <p role="status" aria-live="polite" className="break-words text-[11px] text-muted">
              {remote.waitingMessage}
            </p>
          )}
          <Button size="sm" variant="ghost" className="h-6 w-full px-2 text-[12px] max-md:h-11" onClick={remote.cancel}>
            <X /> Cancel
          </Button>
        </div>
      ) : (
        <Button
          size="sm"
          variant="secondary"
          className="h-6 w-full px-2 text-[12px] max-md:h-11"
          disabled={!remote.syncEnabled}
          onClick={remote.start}
        >
          <CloudDownload /> Download
        </Button>
      )}
      {remote.error && (
        <p role="alert" className="break-words text-[11px] text-muted">
          {remote.error}
        </p>
      )}
    </div>
  );
}

function RemoteRowSubtitle({ documentId, tagNames }: { documentId: string; tagNames: string }) {
  const remote = useRemoteBookState(documentId);
  if (remote.waitingMessage) {
    return (
      <div role="status" aria-live="polite" className="truncate text-[12px] text-muted" title={remote.waitingMessage}>
        {remote.waitingMessage}
      </div>
    );
  }
  if (remote.error) {
    return (
      <div role="alert" className="truncate text-[12px] text-muted" title={remote.error}>
        {remote.error}
      </div>
    );
  }
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <RemoteBookBadge documentId={documentId} className="md:hidden" />
      {tagNames && (
        <span className="truncate text-[12px] text-subtle max-md:hidden">
          <bdi dir="auto">{tagNames}</bdi>
        </span>
      )}
    </div>
  );
}

function RemoteRowButton({ documentId }: { documentId: string }) {
  const remote = useRemoteBookState(documentId);
  return (
    <span className="shrink-0" onClick={(e) => e.stopPropagation()}>
      {remote.active ? (
        <Button
          size="sm"
          variant="ghost"
          className="h-6 px-1.5 text-[11px] max-md:h-11 max-md:min-w-11 max-md:px-2.5 max-md:text-[12px]"
          onClick={remote.cancel}
        >
          Cancel
        </Button>
      ) : (
        <Button
          size="sm"
          variant="ghost"
          className="h-6 px-1.5 text-[11px] max-md:h-11 max-md:min-w-11 max-md:px-2.5 max-md:text-[12px]"
          disabled={!remote.syncEnabled}
          onClick={remote.start}
        >
          Download
        </Button>
      )}
    </span>
  );
}

export const DocumentCard = memo(function DocumentCard({ doc, selected, selecting, onSelect }: CardProps) {
  const activation = useDocumentActivation({ doc, selected, selecting, onSelect }, "library-grid");
  return (
    <DocumentMenu
      doc={doc}
      className="-me-1 grid size-6 shrink-0 place-items-center rounded-md text-subtle opacity-0 hover:bg-bg-subtle hover:text-fg group-hover:opacity-100 group-focus-within:opacity-100 data-[state=open]:opacity-100 max-md:absolute max-md:end-1 max-md:top-0 max-md:size-11 max-md:text-white max-md:opacity-100 max-md:[&_svg]:rounded-md max-md:[&_svg]:bg-black/55 max-md:[&_svg]:size-6 max-md:[&_svg]:p-0.5 max-md:active:bg-black/20"
    >
      {(menu, sheetOpen) => (
        <div
          className={cn(
            "group relative flex cursor-default flex-col rounded-lg p-2 transition-colors max-md:p-0 max-md:active:bg-accent-soft max-md:motion-reduce:transition-none",
            selected ? "bg-accent-soft ring-1 ring-accent/40" : "hover:bg-surface/70",
          )}
          onClick={sheetOpen ? undefined : activation.activate}
        >
          <div className="relative">
            <BookTransitionCover
              source="library-grid"
              doc={doc}
              className={cn(
                "aspect-[2/3] w-full rounded-[5px] shadow-md transition-transform duration-(--motion-fast) ease-(--motion-ease) md:group-hover:shadow-lg motion-safe:md:group-hover:-translate-y-0.5 motion-safe:[@media(pointer:coarse)]:group-active:scale-[0.98]",
                doc.remoteOnly ? "opacity-85" : doc.missing && "opacity-50 grayscale",
              )}
            />
            {doc.favorite && (
              <Star className="absolute end-2 top-2 size-4 fill-warning text-warning drop-shadow max-md:bottom-2 max-md:top-auto" />
            )}
            {!doc.remoteOnly && doc.missing ? (
              <span className="absolute inset-x-2 top-2 flex items-center justify-center gap-1 rounded bg-danger px-1.5 py-1 text-[11px] font-medium text-white max-md:bottom-7 max-md:top-auto">
                <Unlink className="size-3" /> File missing
              </span>
            ) : null}
            <button
              aria-label={selected ? "Deselect" : "Select"}
              onClick={(e) => {
                e.stopPropagation();
                onSelect(doc.id, e);
              }}
              className={cn(
                "absolute start-2 top-2 grid size-5 place-items-center rounded-full border-2 border-white bg-black/30 text-white shadow transition-opacity max-md:after:absolute max-md:after:-inset-3 max-md:motion-reduce:transition-none",
                selected
                  ? "border-accent bg-accent opacity-100"
                  : selecting
                    ? "opacity-100"
                    : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100",
              )}
            >
              {selected && <Check className="size-3" strokeWidth={3} />}
            </button>
            {doc.progress > 0 && doc.status !== "completed" && (
              <div className="absolute inset-x-0 bottom-0 h-[3px] overflow-hidden rounded-b-[5px] bg-black/25">
                <div className="h-full bg-accent" style={{ width: `${doc.progress * 100}%` }} />
              </div>
            )}
          </div>
          <div className="mt-2.5 flex items-start gap-1 px-0.5">
            <div className="min-w-0 flex-1">
              <h3 className="text-[13px] font-medium leading-snug" title={doc.title}>
                <button
                  type="button"
                  data-book-target={doc.id}
                  aria-label={activation.label}
                  className="line-clamp-2 w-full text-start focus-visible:outline-offset-0"
                >
                  <bdi dir="auto">{doc.title}</bdi>
                </button>
              </h3>
              <TextState id={doc.id} />
              <p className="mt-0.5 truncate text-[12px] text-muted">
                <bdi dir="auto">{doc.author || "Unknown author"}</bdi>
              </p>
              {doc.remoteOnly && <RemoteBookBadge documentId={doc.id} className="mt-1" />}
              <p className="mt-1 flex items-center gap-1.5 text-[11px] text-muted">
                <span className="shrink-0 rounded bg-bg-subtle px-1.5 py-px text-[12px] font-medium">{FORMAT_LABEL[doc.format]}</span>
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <StatusDot status={doc.status} />
                  {doc.status === "reading" ? (
                    <bdi dir="ltr">{Math.round(doc.progress * 100)}%</bdi>
                  ) : (
                    <span className="truncate">{STATUS_LABEL[doc.status]}</span>
                  )}
                </span>
              </p>
              {doc.remoteOnly && <RemoteCardControls documentId={doc.id} />}
            </div>
            {menu}
          </div>
        </div>
      )}
    </DocumentMenu>
  );
});

export const DocumentRow = memo(function DocumentRow({
  doc,
  selected,
  selecting,
  onSelect,
  tagNames,
  style,
  compact,
}: CardProps & { tagNames: string; style?: React.CSSProperties; compact: boolean }) {
  const activation = useDocumentActivation({ doc, selected, selecting, onSelect }, "library-list");
  return (
    <DocumentMenu
      doc={doc}
      className="grid size-7 place-items-center rounded-md text-subtle opacity-0 hover:bg-bg-subtle hover:text-fg group-hover:opacity-100 group-focus-within:opacity-100 data-[state=open]:opacity-100 max-md:size-11 max-md:opacity-100 max-md:active:bg-bg-subtle"
    >
      {(menu, sheetOpen) => (
        <div
          style={style}
          onClick={sheetOpen ? undefined : activation.activate}
          className={cn(
            "group grid h-14 cursor-default items-center gap-3 border-b border-border/70 px-3 text-[13px] max-md:active:bg-accent-soft",
            documentListColumns(compact),
            selected ? "bg-accent-soft" : "hover:bg-surface/70",
          )}
        >
          <button
            aria-label={selected ? "Deselect" : "Select"}
            onClick={(e) => {
              e.stopPropagation();
              onSelect(doc.id, e);
            }}
            className={cn(
              "relative grid size-4 place-items-center rounded border transition-opacity max-md:justify-self-center max-md:after:absolute max-md:after:-inset-3.5 max-md:motion-reduce:transition-none",
              selected
                ? "border-accent bg-accent text-accent-fg"
                : "border-border-strong opacity-0 group-hover:opacity-100 group-focus-within:opacity-100",
              selecting && "opacity-100",
            )}
          >
            {selected && <Check className="size-3" strokeWidth={3} />}
          </button>
          <div className="flex min-w-0 items-center gap-3">
            <BookTransitionCover
              source="library-list"
              doc={doc}
              className={cn(
                "h-10 w-7 shrink-0 rounded-[3px] shadow-sm",
                doc.remoteOnly ? "opacity-85" : doc.missing && "opacity-50 grayscale",
              )}
              small
            />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  data-book-target={doc.id}
                  aria-label={activation.label}
                  className="min-w-0 truncate text-start font-medium"
                >
                  <bdi dir="auto">{doc.title}</bdi>
                </button>
                <TextState id={doc.id} compact />
                {doc.favorite && <Star className="size-3 shrink-0 fill-warning text-warning" />}
                {doc.remoteOnly ? (
                  <RemoteBookBadge documentId={doc.id} className="shrink-0 max-md:hidden" />
                ) : doc.missing ? (
                  <Unlink className="size-3 shrink-0 text-danger" />
                ) : null}
              </div>
              {doc.remoteOnly ? (
                <RemoteRowSubtitle documentId={doc.id} tagNames={tagNames} />
              ) : tagNames ? (
                <div className="truncate text-[12px] text-subtle">
                  <bdi dir="auto">{tagNames}</bdi>
                </div>
              ) : null}
            </div>
            {doc.remoteOnly && <RemoteRowButton documentId={doc.id} />}
          </div>
          <span className="truncate text-muted">
            <bdi dir="auto">{doc.author || "—"}</bdi>
          </span>
          <span className="text-[12px] text-muted">{FORMAT_LABEL[doc.format]}</span>
          <span className="flex items-center gap-2 text-[12px] text-muted">
            <StatusDot status={doc.status} />
            {STATUS_LABEL[doc.status]}
          </span>
          <span className="flex items-center gap-2">
            <Progress value={doc.progress} className="w-14" tone={doc.status === "completed" ? "success" : "accent"} />
            <span className="w-8 text-end text-[12px] tabular-nums text-subtle">
              <bdi dir="ltr">{Math.round(doc.progress * 100)}%</bdi>
            </span>
          </span>
          <span className="text-end text-[12px] tabular-nums text-subtle" title={doc.openedAt ? relativeTime(doc.openedAt) : undefined}>
            <bdi dir="ltr">{formatBytes(doc.fileSize)}</bdi>
          </span>
          {menu}
        </div>
      )}
    </DocumentMenu>
  );
});
