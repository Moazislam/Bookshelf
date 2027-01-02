import { useState } from "react";
import { ChevronDown, ChevronUp, CloudDownload, RefreshCw, X } from "lucide-react";
import { Button, Progress, Spinner } from "@/components/ui";
import { useLibrary } from "@/stores/library";
import { useSync } from "@/stores/sync";
import { cn } from "@/utils";
import { downloadPercent, isDownloading } from "./helpers";

export function DownloadQueueBar() {
  const queue = useSync((s) => s.downloadQueue);
  const downloads = useSync((s) => s.downloads);
  const cancelDownload = useSync((s) => s.cancelDownload);
  const cancelAll = useSync((s) => s.cancelAllDownloads);
  const downloadBook = useSync((s) => s.downloadBook);
  const retryFailed = useSync((s) => s.retryFailedDownloads);
  const dismiss = useSync((s) => s.dismissDownloadQueue);
  const clearDownload = useSync((s) => s.clearDownload);
  const byId = useLibrary((s) => s.byId);
  const [expanded, setExpanded] = useState(false);

  const items = queue.map((id) => downloads[id]).filter((d): d is NonNullable<typeof d> => Boolean(d));
  if (!items.length) return null;

  const activeItems = items.filter((d) => isDownloading(d));
  const failedItems = items.filter((d) => d.state === "failed");
  const current =
    activeItems.find((d) => d.state === "downloading" || d.state === "checking" || d.state === "connecting") ?? activeItems[0];
  const currentPercent = downloadPercent(current);
  const currentTitle = current ? (byId[current.documentId]?.title ?? "Book") : null;

  const headline = current
    ? activeItems.length > 1
      ? `Downloading ${activeItems.length} books · ${currentTitle}`
      : `Downloading ${currentTitle}`
    : failedItems.length > 0
      ? `${failedItems.length} ${failedItems.length === 1 ? "download" : "downloads"} failed`
      : "Downloads canceled";

  return (
    <section
      aria-label="Book downloads"
      className={cn(
        "fixed end-4 bottom-4 z-40 w-[min(22rem,calc(100vw-2rem))] rounded-xl border border-border bg-surface shadow-lg",
        "max-md:bottom-[calc(var(--dock-space)+0.75rem)]",
      )}
    >
      <div className="flex items-center gap-2.5 px-3.5 py-2.5">
        {current ? (
          <Spinner className="size-4 shrink-0 text-accent" />
        ) : (
          <CloudDownload aria-hidden="true" className="size-4 shrink-0 text-muted" />
        )}
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px] font-medium text-fg">
            <bdi dir="auto">{headline}</bdi>
          </div>
          {current && currentPercent !== null && (
            <div className="mt-1 flex items-center gap-2">
              <Progress value={currentPercent / 100} className="h-1 flex-1" />
              <span className="text-[11px] tabular-nums text-muted">{currentPercent}%</span>
            </div>
          )}
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={expanded ? "Hide download queue" : "Show download queue"}
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? <ChevronDown /> : <ChevronUp />}
        </Button>
        {activeItems.length === 0 && (
          <Button variant="ghost" size="icon-sm" aria-label="Dismiss downloads" onClick={dismiss}>
            <X />
          </Button>
        )}
      </div>

      {expanded && (
        <div className="border-t border-border px-3.5 py-2">
          <ul className="max-h-56 divide-y divide-border overflow-y-auto">
            {items.map((item) => {
              const title = byId[item.documentId]?.title ?? "Book";
              const pct = downloadPercent(item);
              const active = isDownloading(item);
              const detail =
                item.state === "queued"
                  ? "Queued"
                  : item.state === "checking"
                    ? "Checking…"
                    : item.state === "connecting"
                      ? item.message || "Connecting…"
                      : item.state === "downloading"
                        ? pct !== null
                          ? `${pct}%`
                          : "Downloading…"
                        : item.state === "failed"
                          ? item.message || "Failed"
                          : "Canceled";
              return (
                <li key={item.documentId} className="flex items-center justify-between gap-2 py-2 text-[12px]">
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium text-fg">
                      <bdi dir="auto">{title}</bdi>
                    </div>
                    <div className={cn("truncate", item.state === "failed" ? "text-danger" : "text-muted")}>{detail}</div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {active ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-7 px-2 text-[12px]"
                        onClick={() => void cancelDownload(item.documentId)}
                      >
                        Cancel
                      </Button>
                    ) : (
                      <>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-7 px-2 text-[12px]"
                          onClick={() => void downloadBook(item.documentId)}
                        >
                          <RefreshCw className="size-3" /> Retry
                        </Button>
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          aria-label={`Remove ${title} from queue`}
                          onClick={() => clearDownload(item.documentId)}
                        >
                          <X className="size-3" />
                        </Button>
                      </>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
          <div className="mt-2 flex flex-wrap justify-end gap-2 border-t border-border pt-2">
            {failedItems.length > 0 && (
              <Button size="sm" variant="secondary" onClick={retryFailed}>
                <RefreshCw /> Retry failed
              </Button>
            )}
            {activeItems.length > 0 ? (
              <Button size="sm" variant="ghost" onClick={() => void cancelAll()}>
                Cancel all
              </Button>
            ) : (
              <Button size="sm" variant="ghost" onClick={dismiss}>
                Clear
              </Button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
