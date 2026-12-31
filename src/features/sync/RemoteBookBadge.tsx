import { CloudDownload } from "lucide-react";
import { useSync } from "@/stores/sync";
import { cn } from "@/utils";
import { downloadPercent, isDownloading, remoteDeviceLabel } from "./helpers";

export function useRemoteBookState(documentId: string) {
  const label = useSync((s) => remoteDeviceLabel(s.status?.peers));
  const syncEnabled = useSync((s) => Boolean(s.status?.enabled));
  const download = useSync((s) => s.downloads[documentId]);
  const downloadBook = useSync((s) => s.downloadBook);
  const cancelDownload = useSync((s) => s.cancelDownload);

  const active = isDownloading(download);
  const percent = downloadPercent(download);
  const waitingMessage = download?.state === "connecting" && download.message ? download.message : null;
  const error = download?.state === "failed" ? download.message : null;

  const badgeText = active
    ? download?.state === "checking"
      ? "Checking…"
      : download?.state === "connecting"
        ? waitingMessage
          ? "Waiting…"
          : "Connecting…"
        : percent !== null
          ? `${percent}%`
          : "Downloading…"
    : label;

  return {
    label,
    badgeText,
    download,
    active,
    percent,
    waitingMessage,
    error,
    syncEnabled,
    start: () => void downloadBook(documentId),
    cancel: () => void cancelDownload(documentId),
  };
}

export function RemoteBookBadge({ documentId, className }: { documentId: string; className?: string }) {
  const { badgeText, active } = useRemoteBookState(documentId);
  return (
    <span
      role={active ? "status" : undefined}
      aria-live={active ? "polite" : undefined}
      className={cn(
        "inline-flex max-w-full items-center gap-1 rounded border border-border bg-surface/92 px-1.5 py-0.5 text-[11px] font-medium text-fg shadow-sm backdrop-blur-xs",
        className,
      )}
    >
      <CloudDownload aria-hidden="true" className="size-3 shrink-0 text-muted" />
      <span className="truncate tabular-nums">
        <bdi dir="auto">{badgeText}</bdi>
      </span>
    </span>
  );
}
