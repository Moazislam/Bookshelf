import { memo, useCallback, useMemo, useState } from "react";
import { useLocation, useNavigate, useNavigationType, useViewTransitionState } from "react-router-dom";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import { fileUrl } from "@/services/api";
import { coverPalette, cn, FORMAT_LABEL } from "@/utils";
import type { Document } from "@/types";
import { cacheCoverColor, readCoverColor } from "./coverColor";

type CoverProps = {
  doc: Pick<Document, "id" | "title" | "author" | "format" | "hasCover" | "updatedAt">;
  className?: string;
  small?: boolean;
  transitionName?: string;
};

interface BookOrigin {
  source: string;
  readerPath: string;
  scrollTop: number;
  native: boolean;
  focusBookId?: string;
}

// The same title can appear in several places. Remember the selected cover by
// history entry so a Back transition only names the element that opened it.
const bookOrigins = new Map<string, BookOrigin>();

export function useOpenBook() {
  const navigate = useNavigate();
  const { key } = useLocation();
  const reduced = useReducedMotion();

  return (to: string, source: string, focusBookId?: string) => {
    const native = !reduced && typeof document.startViewTransition === "function";
    bookOrigins.delete(key);
    bookOrigins.set(key, {
      source,
      readerPath: to.split("?")[0],
      scrollTop: document.getElementById("main-scroll")?.scrollTop ?? 0,
      native,
      focusBookId,
    });
    if (bookOrigins.size > 32) bookOrigins.delete(bookOrigins.keys().next().value!);
    void navigate(to, { viewTransition: native, state: { fromBookCover: true } });
  };
}

export function useBookReturn() {
  const { key } = useLocation();
  const action = useNavigationType();
  return useMemo(() => (action === "POP" ? bookOrigins.get(key) : undefined), [action, key]);
}

export function BookTransitionCover({ source, ...props }: CoverProps & { source: string }) {
  const { key } = useLocation();
  const readerPath = `/read/${props.doc.id}`;
  const transitioning = useViewTransitionState(readerPath);
  const origin = bookOrigins.get(key);
  const shared = transitioning && origin?.readerPath === readerPath && origin.source === source;
  return <DocumentCover {...props} transitionName={shared ? "reader-cover" : undefined} />;
}

/**
 * Real cover thumbnail when we have one, otherwise a typographic cover
 * generated from the title so every document still looks intentional.
 */
export const DocumentCover = memo(function DocumentCover({ doc, className, small, transitionName }: CoverProps) {
  const { id, updatedAt } = doc;
  const src = doc.hasCover ? fileUrl.cover(id, updatedAt) : null;
  const [loaded, setLoaded] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [failedCors, setFailedCors] = useState<string | null>(null);
  const showCachedCover = useCallback(
    (img: HTMLImageElement | null) => {
      if (!img?.complete || !img.naturalWidth) return;
      cacheCoverColor(id, updatedAt, img);
      setLoaded(src);
    },
    [id, src, updatedAt],
  );
  if (src && failed !== src) {
    const color = readCoverColor(id, updatedAt);
    const useCors = failedCors !== src;
    return (
      <div
        className={cn("relative overflow-hidden bg-bg-subtle", className)}
        style={{
          backgroundColor: color ? `color-mix(in srgb, ${color} 35%, var(--bg-subtle))` : undefined,
          viewTransitionName: transitionName,
        }}
      >
        <img
          key={`${src}:${useCors}`}
          ref={showCachedCover}
          crossOrigin={useCors ? "anonymous" : undefined}
          src={src}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          onLoad={(event) => showCachedCover(event.currentTarget)}
          onError={() => {
            // Some webviews can display a custom-protocol image without allowing canvas reads.
            if (useCors) setFailedCors(src);
            else setFailed(src);
          }}
          className={cn(
            "absolute inset-0 size-full object-cover transition-opacity duration-(--motion-normal) ease-(--motion-ease) motion-reduce:transition-none",
            loaded === src ? "opacity-100" : "opacity-0",
          )}
        />
        <div className="pointer-events-none absolute inset-0 rounded-[inherit] ring-1 ring-inset ring-border" />
      </div>
    );
  }
  const [bg, fg] = coverPalette(doc.title);
  return (
    <div
      className={cn("relative flex flex-col overflow-hidden", className)}
      style={{ background: bg, color: fg, viewTransitionName: transitionName }}
    >
      <div className="absolute inset-y-0 start-0 w-[6%] bg-black/15" />
      {small ? (
        <div className="m-auto font-serif text-xs font-medium opacity-90">{FORMAT_LABEL[doc.format].slice(0, 3)}</div>
      ) : (
        <div className="@container flex h-full flex-col p-[11%] ps-[16%]">
          <div aria-hidden className="mt-[9%] h-[1.5cqw] w-1/3 rounded-full bg-current opacity-60" />
          <div className="mt-[12%] line-clamp-5 break-words font-serif text-[15cqw] font-medium leading-[1.15]">
            <bdi dir="auto">{doc.title}</bdi>
          </div>
          <div className="mt-auto line-clamp-2 border-t border-current/30 pt-[6%] text-[8cqw] opacity-80">
            <bdi dir="auto">{doc.author || FORMAT_LABEL[doc.format]}</bdi>
          </div>
        </div>
      )}
    </div>
  );
});
