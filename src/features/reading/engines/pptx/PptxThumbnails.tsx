import { useEffect, useRef } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Spinner } from "@/components/ui";
import { useReader } from "../../store";
import { cn } from "@/utils";
import { PptxSlide, usePptxDeck } from "./slides";

export function PptxThumbnails() {
  const deck = usePptxDeck((s) => s.deck);
  const docId = useReader((s) => s.doc?.id);
  const location = useReader((s) => s.location);
  const engine = useReader((s) => s.engine);
  const current = location?.page ?? 1;
  const ref = useRef<HTMLDivElement>(null);
  const list = useVirtualizer({
    count: deck?.total ?? 0,
    getScrollElement: () => ref.current,
    estimateSize: () => 126,
    overscan: 3,
  });
  useEffect(() => {
    if (deck?.id === docId) list.scrollToIndex(current - 1, { align: "auto" });
  }, [current, deck, docId, list]);

  if (!deck || deck.id !== docId)
    return (
      <div className="grid h-full place-items-center">
        <Spinner />
      </div>
    );
  return (
    <div ref={ref} className="h-full overflow-y-auto px-3 py-2">
      <div className="relative" style={{ height: list.getTotalSize() }}>
        {list.getVirtualItems().map((item) => {
          const page = item.index + 1;
          return (
            <button
              key={item.key}
              type="button"
              aria-label={`Go to slide ${page}`}
              aria-current={current === page ? "page" : undefined}
              onClick={() => engine?.goToPage?.(page)}
              className="absolute inset-x-0 flex flex-col items-center gap-1 py-2"
              style={{ top: item.start, height: item.size }}
            >
              <div
                className={cn(
                  "h-[90px] w-[160px] max-w-full overflow-hidden rounded-sm bg-bg-subtle shadow-sm ring-1 ring-border",
                  current === page && "ring-2 ring-accent",
                )}
              >
                <PptxSlide key={`${deck.id}:${page}`} deck={deck} page={page} thumbnail />
              </div>
              <span className={cn("text-[11px] tabular-nums", current === page ? "font-semibold text-accent" : "text-subtle")}>{page}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export default PptxThumbnails;
