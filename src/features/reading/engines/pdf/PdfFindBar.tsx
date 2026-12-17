import { ChevronDown, ChevronUp, Search, WholeWord, X } from "lucide-react";
import { IconButton, Input } from "@/components/ui";
import type { usePdfFind } from "./usePdfFind";

export function PdfFindBar({ find }: { find: ReturnType<typeof usePdfFind> }) {
  if (!find.isOpen) return null;
  const { request, updateRequest, inputRef, index, total, searching, step, close } = find;
  const count = total ? `${index} of ${total}` : searching ? "Searching…" : request.query.trim() ? "No matches" : "";
  // The layout follows the bar's own width, since side panels can leave a narrow reader in a wide
  // window: input and Close share the first row, the other controls and the count wrap below.
  // z-40 keeps Close and the arrows above the page scrubber (z-30) along the trailing edge, and
  // --reader-chrome-top moves the bar below the full-screen toolbar while that is revealed.
  return (
    <div
      role="search"
      aria-label="Find in PDF"
      className="@container relative z-40 order-first shrink-0 translate-y-(--reader-chrome-top) border-b border-border bg-bg transition-[translate] duration-(--motion-fast) ease-(--motion-ease)"
    >
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 px-2 py-1 @md:grid-cols-[minmax(0,18rem)_auto_1fr_auto]">
        <div className="relative">
          <Search className="pointer-events-none absolute start-2.5 top-1/2 size-3.5 -translate-y-1/2 text-subtle" aria-hidden="true" />
          <Input
            ref={inputRef}
            aria-label="Find in PDF"
            placeholder="Find in PDF…"
            autoComplete="off"
            enterKeyHint="search"
            spellCheck={false}
            value={request.query}
            onChange={(event) => updateRequest({ query: event.target.value })}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
              event.preventDefault();
              event.stopPropagation();
              step(event.shiftKey ? -1 : 1);
            }}
            className="ps-8 max-md:min-h-11"
          />
        </div>
        <div className="col-span-2 row-start-2 flex flex-wrap items-center @md:col-span-1 @md:col-start-2 @md:row-start-1">
          <IconButton label="Previous match" shortcut="Shift+Enter" onClick={() => step(-1)} disabled={!total}>
            <ChevronUp />
          </IconButton>
          <IconButton label="Next match" shortcut="Enter / F3" onClick={() => step(1)} disabled={!total}>
            <ChevronDown />
          </IconButton>
          <IconButton label="Match case" active={request.matchCase} onClick={() => updateRequest({ matchCase: !request.matchCase })}>
            Aa
          </IconButton>
          <IconButton label="Match whole word" active={request.wholeWord} onClick={() => updateRequest({ wholeWord: !request.wholeWord })}>
            <WholeWord />
          </IconButton>
          <span role="status" className="ms-2 whitespace-nowrap text-[12px] tabular-nums text-muted">
            {count}
          </span>
        </div>
        <IconButton label="Close find" shortcut="Esc" className="col-start-2 row-start-1 @md:col-start-4" onClick={close}>
          <X />
        </IconButton>
      </div>
    </div>
  );
}
