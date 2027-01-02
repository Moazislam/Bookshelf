import { useNavigate } from "react-router-dom";
import { jumpToHighlight } from "@/features/reading/AnnotationPopovers";
import { useReader } from "@/features/reading/store";
import { cn } from "@/utils";
import type { AssistantCitation } from "./types";

export function useJumpToCitation(mode: "reader" | "global", onJump?: () => void) {
  const navigate = useNavigate();
  return (citation: AssistantCitation) => {
    if (citation.noteId) {
      navigate(`/notes?note=${encodeURIComponent(citation.noteId)}`);
      onJump?.();
      return;
    }
    if (mode === "reader") {
      const state = useReader.getState();
      if (state.doc?.id === citation.documentId && state.engine) {
        if (citation.highlightId) {
          const hl = state.highlights.find((h) => h.id === citation.highlightId);
          if (hl) {
            jumpToHighlight(hl);
            onJump?.();
            return;
          }
        }
        if (citation.locator) {
          state.engine.goTo(citation.locator);
          onJump?.();
          return;
        }
      }
    }
    if (!citation.documentId) return;
    if (citation.highlightId) {
      navigate(`/read/${citation.documentId}?hl=${encodeURIComponent(citation.highlightId)}`);
    } else if (citation.locator) {
      navigate(`/read/${citation.documentId}?loc=${encodeURIComponent(citation.locator)}`);
    } else {
      navigate(`/read/${citation.documentId}`);
    }
    onJump?.();
  };
}

export function CitationBadge({
  citation,
  active,
  showBook,
  onHover,
  onClick,
  className,
}: {
  citation: AssistantCitation;
  active: boolean;
  showBook?: boolean;
  onHover: (n: number | null) => void;
  onClick: () => void;
  className?: string;
}) {
  const title = showBook ? `${citation.documentTitle} · ${citation.label}` : citation.label;
  return (
    <button
      type="button"
      data-citation-badge={citation.n}
      title={`Jump to ${title}`}
      aria-label={`Citation ${citation.n}: ${title}`}
      onMouseEnter={() => onHover(citation.n)}
      onMouseLeave={() => onHover(null)}
      onFocus={() => onHover(citation.n)}
      onBlur={() => onHover(null)}
      onClick={onClick}
      className={cn(
        "inline-flex h-5 max-w-full items-center gap-1 rounded-full border px-1.5 align-baseline text-[11px] font-medium transition-[background-color,border-color,color,transform] active:scale-95",
        active ? "border-accent bg-accent text-accent-fg shadow-sm" : "border-accent/25 bg-accent-soft text-accent hover:border-accent/55",
        className,
      )}
    >
      <span className="tabular-nums">[{citation.n}]</span>
      <span className="max-w-36 truncate">
        <bdi dir="auto">{citation.label}</bdi>
      </span>
    </button>
  );
}
