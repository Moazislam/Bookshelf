import { Minus, Plus } from "lucide-react";
import { Button } from "@/components/ui";
import { RollingNumber } from "@/components/ui/RollingNumber";
import { ASSISTANT_WPM_MAX, ASSISTANT_WPM_MIN, ASSISTANT_WPM_STEP, useSettings } from "@/stores/settings";
import { cn } from "@/utils";
import type { ReadingSpeed } from "./calculators";
import type { AssistantMetric } from "./types";

/**
 * Stat tile grid using BookShelf's `RollingNumber` for vertical digit transitions.
 * Offers a speed stepper for pace calculations with an adjustable speed.
 */
export function MetricGrid({
  metrics,
  speed,
  compact = false,
  onSpeedChange,
}: {
  metrics: AssistantMetric[];
  speed?: ReadingSpeed;
  compact?: boolean;
  onSpeedChange: (speed: ReadingSpeed) => void;
}) {
  const defaultWpm = useSettings((s) => s.values["assistant.wpm"]);
  const pagePace = speed?.unit === "pages/hr";
  const min = pagePace ? 1 : ASSISTANT_WPM_MIN;
  const max = pagePace ? 999 : ASSISTANT_WPM_MAX;
  const step = pagePace ? 1 : ASSISTANT_WPM_STEP;
  const changeSpeed = (delta: number) => {
    if (!speed) return;
    const value = Math.min(max, Math.max(min, speed.value + delta));
    onSpeedChange({ ...speed, value });
  };

  if (!metrics.length) return null;

  return (
    <div className="space-y-2">
      <div className={cn("grid gap-2", compact ? "grid-cols-2" : "grid-cols-2 sm:grid-cols-4")}>
        {metrics.map((metric, idx) => (
          <div key={`${metric.label}-${idx}`} className="rounded-xl border border-border/80 bg-surface-2/80 px-2.5 py-2 shadow-xs">
            <div className="truncate text-[11px] font-medium text-subtle">{metric.label}</div>
            <div className="mt-0.5 text-[15px] font-semibold tracking-tight text-fg">
              <RollingNumber value={metric.value} />
            </div>
            {metric.detail && (
              <div className="mt-0.5 truncate text-[11px] text-muted" title={metric.detail}>
                <bdi dir="auto">{metric.detail}</bdi>
              </div>
            )}
          </div>
        ))}
      </div>

      {speed && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-surface px-2.5 py-1.5 text-[12px]">
          <span className="text-muted">Adjust speed</span>
          <div className="flex max-w-full flex-wrap items-center gap-1.5">
            <Button
              size="icon-sm"
              variant="secondary"
              aria-label="Decrease reading speed"
              disabled={speed.value <= min}
              onClick={() => changeSpeed(-step)}
            >
              <Minus />
            </Button>
            <span className="min-w-[4.5rem] text-center font-medium tabular-nums text-fg">
              <RollingNumber value={`${speed.value} ${speed.unit}`} />
            </span>
            <Button
              size="icon-sm"
              variant="secondary"
              aria-label="Increase reading speed"
              disabled={speed.value >= max}
              onClick={() => changeSpeed(step)}
            >
              <Plus />
            </Button>
            {speed.unit === "WPM" && speed.value !== defaultWpm && (
              <Button
                size="sm"
                variant="ghost"
                className="h-7 px-2 text-[11px] text-accent"
                onClick={() => useSettings.getState().set("assistant.wpm", speed.value)}
              >
                Set default
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
