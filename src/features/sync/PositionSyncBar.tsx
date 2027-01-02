import { X } from "lucide-react";
import { Button, IconButton } from "@/components/ui";
import { cn } from "@/utils";

export interface SyncedPositionNotice {
  locator: string;
  progress: number;
  device: string;
  shownAtLocator: string;
  movesBackwards?: boolean;
}

export function formatSyncedPositionLabel(notice: SyncedPositionNotice): string {
  const pct = Math.round(notice.progress * 100);
  if (notice.movesBackwards) {
    return `Go back to ${pct}% (earlier), read on ${notice.device}`;
  }
  return `Go to ${pct}%, read on ${notice.device}`;
}

export function PositionSyncBar({
  notice,
  atScreenEdge,
  onGo,
  onClose,
}: {
  notice: SyncedPositionNotice;
  atScreenEdge?: boolean;
  onGo: () => void;
  onClose: () => void;
}) {
  const label = formatSyncedPositionLabel(notice);

  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        "absolute inset-x-0 bottom-full z-30 border-t border-border bg-surface px-4 py-2.5 text-fg shadow-[0_-8px_16px_var(--bg)]",
        atScreenEdge && "pb-[calc(env(safe-area-inset-bottom,0px)+0.625rem)]",
      )}
    >
      <div className="mx-auto flex max-w-3xl flex-wrap items-center justify-between gap-2">
        <span className="min-w-0 flex-1 text-[13px] font-medium">
          <bdi dir="auto">{label}</bdi>
        </span>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button size="sm" variant="primary" onClick={onGo}>
            Go
          </Button>
          <IconButton label="Close" size="icon-sm" onClick={onClose}>
            <X />
          </IconButton>
        </div>
      </div>
    </div>
  );
}
