import { useEffect, useState } from "react";
import { CircleCheck, X } from "lucide-react";
import { DocumentCover } from "@/components/library/DocumentCover";
import { Button, IconButton } from "@/components/ui";
import { unsavedReadingSeconds } from "@/features/reading/session";
import { useReader } from "@/features/reading/store";
import { nextInQueue } from "@/pages/Dashboard/queueOrder";
import { api } from "@/services/api";
import { useLibrary } from "@/stores/library";
import { useSettings } from "@/stores/settings";
import { cn, formatDuration } from "@/utils";
import type { Document } from "@/types";

interface FinishedCardProps {
  doc: Document;
  /** The footer that normally clears the screen's bottom edge is hidden. */
  atScreenEdge: boolean;
  onClose: () => void;
  onStart: (id: string) => void;
}

/** Marks the moment a book is finished. It sits below the page, which stays readable to its last line, and takes neither the focus nor the keys. */
export function FinishedCard({ doc, atScreenEdge, onClose, onStart }: FinishedCardProps) {
  const highlights = useReader((s) => s.highlights.length);
  const docs = useLibrary((s) => s.documents);
  const order = useSettings((s) => s.values["library.queue"]);
  const next = nextInQueue(order, docs, doc.id);
  const [seconds, setSeconds] = useState<number>();

  useEffect(() => {
    let alive = true;
    const unsaved = unsavedReadingSeconds();
    api
      .getResumeDetails(doc.id)
      .then((details) => alive && setSeconds((details?.activeSeconds ?? 0) + unsaved))
      .catch((e) => {
        console.warn("Could not read the reading time", e);
        if (alive) setSeconds(0);
      });
    return () => {
      alive = false;
    };
  }, [doc.id]);

  const facts = [
    seconds !== undefined && seconds >= 60 && `${formatDuration(seconds)} of reading`,
    highlights > 0 && `${highlights} ${highlights === 1 ? "highlight" : "highlights"}`,
  ].filter(Boolean);

  return (
    <section
      aria-label="Finished"
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.stopPropagation();
        onClose();
      }}
      className={cn(
        "border-t border-border bg-surface px-4 py-3 text-fg motion-safe:animate-slide-up",
        atScreenEdge && "pb-[calc(env(safe-area-inset-bottom,0px)+0.75rem)]",
      )}
    >
      <div className="mx-auto flex max-w-3xl flex-wrap items-center gap-3">
        <DocumentCover doc={doc} small className="h-18 w-12 shrink-0 rounded-sm shadow-sm" />
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-1.5 text-[13px] font-medium text-success">
            <CircleCheck aria-hidden className="size-4 shrink-0" />
            Finished
          </p>
          <p className="mt-0.5 line-clamp-2 font-serif text-base leading-snug font-semibold">
            <bdi dir="auto">{doc.title}</bdi>
          </p>
          {/* Holds its line while the reading time loads. */}
          <p className="mt-0.5 min-h-[1lh] text-[13px] tabular-nums text-muted">{seconds !== undefined && facts.join(" · ")}</p>
        </div>
        {next && (
          <div className="flex min-w-0 items-center gap-3 max-md:order-last max-md:w-full max-md:border-t max-md:border-border max-md:pt-3 md:max-w-1/2">
            <div className="min-w-0 flex-1 text-[13px] md:text-end">
              <p className="text-muted">Next in your queue</p>
              <p className="truncate font-medium">
                <bdi dir="auto">{next.title}</bdi>
              </p>
            </div>
            <Button variant="primary" onClick={() => onStart(next.id)}>
              Start next
            </Button>
          </div>
        )}
        <IconButton label="Close" onClick={onClose} className="max-md:-me-2 max-md:self-start">
          <X />
        </IconButton>
      </div>
    </section>
  );
}
