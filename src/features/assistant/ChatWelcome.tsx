import { ArrowUpRight, BookMarked, BookOpen, Clock3, Highlighter, ListTree, NotebookPen, RotateCcw } from "lucide-react";
import type { Document } from "@/types";
import { cn } from "@/utils";

function BookIllustration() {
  return (
    <svg
      viewBox="0 0 156 96"
      aria-hidden="true"
      className="h-full w-auto text-accent"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <ellipse cx="78" cy="84" rx="54" ry="4" fill="currentColor" opacity=".09" stroke="none" />
      <path d="M78 81Q53 67 21 73L27 36Q56 32 78 47Q100 32 129 36L135 73Q103 67 78 81Z" fill="currentColor" />
      <path d="M78 79Q56 65 25 69L31 32Q56 30 78 46Q100 30 125 32L131 69Q100 65 78 79Z" className="fill-surface" />
      <path d="M78 77Q57 59 30 65L36 27Q59 26 78 44Q97 26 120 27L126 65Q99 59 78 77Z" className="fill-surface" />
      <path d="M78 44V76Q64 61 43 54L47 30Q65 33 78 44Z" fill="currentColor" opacity=".1" stroke="none" />
      <path
        d="M78 44V76M40 38Q56 38 70 48M39 45Q55 45 69 55M38 52Q49 52 60 57M116 38Q100 38 86 48M117 45Q101 45 87 55M118 52Q106 52 97 57"
        opacity=".55"
        strokeWidth="1.3"
      />
      <path d="M101 32L104 52L108 47L114 49L111 29Z" fill="currentColor" />
      <path d="M77 5Q79 18 90 20Q79 22 77 35Q75 22 64 20Q75 18 77 5Z" fill="currentColor" stroke="none" />
      <path d="M99 6V18M93 12H105M49 11V21M44 16H54M17 42L11 38M15 50H6M139 42L145 38M141 50H150" />
    </svg>
  );
}

export function ChatWelcome({
  compact,
  reader,
  doc,
  documents,
  onSend,
}: {
  compact: boolean;
  reader: boolean;
  doc: Document | null;
  documents: Document[];
  onSend: (q: string) => void;
}) {
  const recent = doc ?? documents.find((d) => d.status === "reading" && d.textSource !== "none") ?? documents.find((d) => d.textIndexed);
  const suggestions = [
    ...(recent
      ? [
          {
            icon: BookOpen,
            title: reader ? "Summarize this chapter" : doc ? "Summarize this book" : "Summarize a book",
            hint: recent.title,
            query: reader ? "Summarize this chapter" : doc ? "Summarize this book" : "Summarize " + recent.title,
          },
          {
            icon: Clock3,
            title: "Plan my reading",
            hint: recent.title,
            query: doc ? "How long to finish?" : "How long to finish " + recent.title + "?",
          },
        ]
      : [{ icon: BookMarked, title: "My current reads", hint: "See what’s in progress", query: "What am I reading?" }]),
    ...(doc
      ? [{ icon: RotateCcw, title: "Recap so far", hint: "Up to my reading position", query: "Recap so far" }]
      : [{ icon: NotebookPen, title: "Find my notes", hint: "Across my library", query: "My notes" }]),
    { icon: Highlighter, title: "My highlights", hint: doc ? "In this book" : "Across my library", query: "My highlights" },
  ];
  return (
    <div
      className={cn(
        "mx-auto flex min-h-full max-w-xl flex-col items-center justify-center text-center",
        compact ? "py-3" : "py-1 md:pt-5 md:pb-12",
      )}
    >
      <div
        className={
          compact
            ? "flex w-full flex-col items-center gap-3 [@media(max-height:680px)]:flex-row [@media(max-height:680px)]:text-start"
            : "contents"
        }
      >
        <div className={cn(compact ? "h-20 shrink-0 [@media(max-height:680px)]:h-9" : "mb-3 h-[60px] md:h-24")}>
          <BookIllustration />
        </div>
        <div className="min-w-0 max-w-full">
          <h2
            className={cn(
              "font-serif font-medium tracking-tight text-fg",
              compact ? "text-2xl [@media(max-height:680px)]:text-[17px]" : "text-[25px] md:text-[32px]",
            )}
          >
            {doc ? "Ask about this book" : "What are you reading?"}
          </h2>
          <p
            className={cn(
              "max-w-sm text-muted [overflow-wrap:anywhere]",
              compact ? "mt-1 truncate text-sm [@media(max-height:680px)]:text-xs" : "mt-2 text-sm leading-relaxed",
            )}
          >
            {doc ? <bdi dir="auto">{doc.title}</bdi> : "Ask a question about your books, find a passage, or pick up where you left off."}
          </p>
        </div>
      </div>
      <div
        className={cn(
          "grid w-full gap-2 text-start",
          compact ? "mt-6 grid-cols-2 [@media(max-height:680px)]:mt-4" : "mt-5 sm:mt-7 sm:grid-cols-2 sm:gap-3",
        )}
      >
        {suggestions.map(({ icon: Icon, title, hint, query }) => (
          <button
            key={title}
            type="button"
            onClick={() => onSend(query)}
            title={query}
            className={cn(
              "group flex min-w-0 items-center rounded-2xl border border-border bg-surface text-start shadow-xs transition-colors hover:border-accent/50 hover:bg-accent-soft/40 active:bg-accent-soft",
              compact ? "gap-2 px-2.5 py-2 min-h-16 [@media(max-height:680px)]:min-h-12" : "gap-3 px-3.5 py-2.5 sm:py-3",
              reader && "md:min-h-14",
            )}
          >
            <Icon aria-hidden className="size-[18px] shrink-0 text-accent" />
            <span className="min-w-0 flex-1">
              <span className="block text-[13px] font-semibold text-fg">{title}</span>
              {!reader && (
                <span className="mt-0.5 block truncate text-xs text-muted">
                  <bdi dir="auto">{hint}</bdi>
                </span>
              )}
            </span>
            {!compact && (
              <ArrowUpRight
                aria-hidden
                className="size-4 shrink-0 text-subtle transition-transform group-hover:text-accent motion-safe:group-hover:-translate-y-0.5 rtl:-scale-x-100"
              />
            )}
          </button>
        ))}
      </div>
      <button
        type="button"
        className="mt-3 inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-muted hover:text-accent"
        onClick={() => onSend("Help")}
      >
        <ListTree aria-hidden className="size-4" />
        What can I ask?
      </button>
    </div>
  );
}
