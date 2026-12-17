import { Picker } from "@/components/ui/Picker";
import { useLayoutEffect, useRef } from "react";
import { Pause, Play, SkipBack, SkipForward, X } from "lucide-react";
import { IconButton } from "@/components/ui";
import { cn } from "@/utils";
import { speechLanguageKey } from "./language";
import type { useReadAloud } from "./useReadAloud";

const rates = [0.75, 1, 1.25, 1.5, 2] as const;
const languageNames = typeof Intl.DisplayNames === "function" ? new Intl.DisplayNames(["en"], { type: "language" }) : undefined;
const readerPagingKeys = new Set([" ", "ArrowLeft", "ArrowRight", "PageUp", "PageDown"]);
const playerButton = "shrink-0 max-md:size-10";

function voiceMessage(language: string) {
  const key = speechLanguageKey(language);
  try {
    return `No ${languageNames?.of(key) ?? key} voice`;
  } catch {
    return "No voice for this language";
  }
}

export function ReadAloudBar({
  player,
  phone,
  className,
  returnFocus,
}: {
  player: ReturnType<typeof useReadAloud>;
  phone: boolean;
  className?: string;
  returnFocus: () => void;
}) {
  const bar = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!phone) bar.current?.focus({ preventScroll: true });
  }, [phone]);
  const { state, preparing, toggle } = player;
  const playing = state.status === "playing" || state.status === "loading";
  const canPlay = !preparing && Boolean(state.page);
  const canSkip = canPlay && Boolean(state.sentence) && state.status !== "loading";
  const missingVoice = player.missingVoice ? voiceMessage(state.language) : undefined;
  const playbackError = state.status === "error" ? (state.error ?? "Could not read aloud") : undefined;
  const message = player.message ?? (preparing ? "Loading…" : undefined) ?? [missingVoice, playbackError].filter(Boolean).join(". ");
  const close = () => {
    if (bar.current?.contains(document.activeElement)) returnFocus();
    player.close();
  };

  return (
    <div
      ref={bar}
      role="group"
      aria-label="Read aloud"
      tabIndex={phone ? undefined : 0}
      className={cn(
        "border-t border-border bg-bg px-2 py-1 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring/40 md:px-4",
        className,
      )}
      onKeyDown={(e) => {
        if (phone) return;
        // Menu events bubble through the portal. Keep them away from reader shortcuts.
        if (e.defaultPrevented || !e.currentTarget.contains(e.target as Node)) {
          e.stopPropagation();
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          close();
          return;
        }
        if (!readerPagingKeys.has(e.key)) return;
        // Keep keyboard behavior in the buttons without paging the book.
        e.stopPropagation();
        if (e.key !== " " || e.target !== e.currentTarget || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
        e.preventDefault();
        if (!e.repeat && canPlay) toggle();
      }}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-1 md:flex-nowrap">
        {/* Media controls keep their usual left-to-right order in an RTL layout. */}
        <div dir="ltr" className="flex shrink-0 items-center gap-x-1">
          <IconButton label="Previous sentence" side="top" className={playerButton} disabled={!canSkip} onClick={player.previous}>
            <SkipBack />
          </IconButton>
          <IconButton
            label={playing ? "Pause" : "Play"}
            side="top"
            variant="subtle"
            className={playerButton}
            disabled={!canPlay}
            onClick={toggle}
          >
            {playing ? <Pause /> : <Play />}
          </IconButton>
          <IconButton
            label="Next sentence"
            side="top"
            className={playerButton}
            disabled={!canSkip || state.status === "finished"}
            onClick={player.next}
          >
            <SkipForward />
          </IconButton>
        </div>
        <Picker
          title="Speed"
          className="w-[5rem] shrink-0 gap-1 px-1.5 text-[13px]"
          value={player.rate}
          onChange={(id) => player.setRate(id)}
          options={rates.map((id) => ({ id, label: String(id) + "×" }))}
        />
        <Picker
          title="Voice"
          className="min-w-20 flex-1 gap-1 px-2 text-[13px] md:max-w-64"
          value={player.voice?.id ?? ""}
          disabled={!canPlay || !player.voice}
          onChange={(id) => player.setVoice(id)}
          options={player.voices.map((voice) => ({
            id: voice.id,
            label: player.missingVoice ? voice.name + " (" + voice.lang + ")" : voice.name,
          }))}
        />
        <div
          role="status"
          title={message || undefined}
          className={cn(
            "order-last min-w-0 basis-full truncate px-1 pb-0.5 text-[11px] text-subtle md:order-none md:basis-auto md:pb-0",
            !message && "sr-only",
          )}
        >
          {message}
        </div>
        <IconButton label="Close read aloud" side="top" className={cn(playerButton, "ms-auto")} onClick={close}>
          <X />
        </IconButton>
      </div>
    </div>
  );
}
