import * as Popover from "@radix-ui/react-popover";
import { Info } from "lucide-react";
import { cn } from "@/utils";
import type { AssistantTrace } from "./types";

/** Show how an answer was calculated without interrupting the transcript. */
export function RuleTrace({ trace, className }: { trace: AssistantTrace; className?: string }) {
  return (
    <Popover.Root>
      <Popover.Trigger type="button" className={cn("inline-flex min-h-8 items-center gap-1.5 text-xs text-muted hover:text-fg", className)}>
        <Info className="size-3.5" aria-hidden />
        Details
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="top"
          align="start"
          sideOffset={6}
          collisionPadding={12}
          aria-label="Answer details"
          className="z-[100] max-h-[var(--radix-popover-content-available-height)] overflow-y-auto w-80 max-w-[calc(100vw-24px)] rounded-xl border border-border bg-surface p-3 text-xs text-fg shadow-lg"
        >
          <div className="flex items-center justify-between gap-3 font-medium">
            {trace.rule}
            <span className="text-muted">{trace.elapsedMs} ms</span>
          </div>
          <div className="mt-1 text-muted">{trace.summary}</div>
          <dl className="mt-2 space-y-1 border-t border-border/70 pt-2 text-[11px]">
            {trace.steps.map((step, index) => (
              <div key={index} className="flex items-baseline justify-between gap-3">
                <dt className="shrink-0 font-medium text-subtle">{step.label}</dt>
                <dd className="min-w-0 text-end text-muted [overflow-wrap:anywhere]">
                  <bdi dir="auto">{step.detail}</bdi>
                </dd>
              </div>
            ))}
            <div className="flex items-baseline justify-between gap-3 pt-0.5 text-subtle">
              <dt className="shrink-0 font-medium">Runtime</dt>
              <dd className="text-end">Offline · English rules</dd>
            </div>
          </dl>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
