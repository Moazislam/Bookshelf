import { cn, formatDuration } from "@/utils";
import { chartKeyTarget } from "./rovingKeys";

const STEPS = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: 1, ArrowDown: -1 };

/** Bars of reading time. One tab stop: arrow keys move between bars. Time always runs left to right. */
export function ActivityBars({
  bars,
  selected,
  onSelect,
  className,
}: {
  bars: { label: string; seconds: number }[];
  selected: number;
  onSelect: (index: number) => void;
  className?: string;
}) {
  const peak = Math.max(1, ...bars.map((bar) => bar.seconds));
  return (
    <div dir="ltr" role="group" aria-label="Reading time by date" className={cn("flex items-end border-b border-border", className)}>
      {bars.map((bar, i) => (
        <button
          key={bar.label}
          type="button"
          tabIndex={i === selected ? 0 : -1}
          aria-pressed={i === selected}
          aria-label={bar.label + ", " + formatDuration(bar.seconds)}
          onClick={() => onSelect(i)}
          onKeyDown={(event) => {
            const next = chartKeyTarget(event, i, bars.length, STEPS);
            if (next === undefined) return;
            onSelect(next);
            event.currentTarget.parentElement!.querySelectorAll("button")[next].focus();
          }}
          className="flex h-full min-w-0 flex-1 items-end justify-center rounded-t-lg hover:bg-bg-subtle"
        >
          <span
            className={cn(
              "w-2/3 max-w-12 origin-bottom rounded-t-md transition-[height,background-color] duration-(--motion-normal) ease-(--motion-ease) motion-safe:animate-[bar-grow_var(--motion-normal)_var(--motion-ease)]",
              i === selected ? "bg-accent" : bar.seconds ? "bg-accent/45" : "bg-border-strong",
            )}
            style={{ height: bar.seconds ? Math.max(4, (bar.seconds / peak) * 100) + "%" : "2px" }}
          />
        </button>
      ))}
    </div>
  );
}
