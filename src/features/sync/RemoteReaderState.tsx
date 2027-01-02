import { useEffect, useRef } from "react";
import { CloudDownload, Link, X } from "lucide-react";
import { DocumentCover } from "@/components/library/DocumentCover";
import { CaptionStrip } from "@/components/layout/WindowControls";
import { Button, Progress, Spinner } from "@/components/ui";
import { relinkDocument } from "@/features/documents/actions";
import { api } from "@/services/api";
import type { Document } from "@/types";
import { RemoteBookBadge, useRemoteBookState } from "./RemoteBookBadge";

export function RemoteReaderState({
  doc,
  onBack,
  onRelinked,
  autoDownload = true,
}: {
  doc: Document;
  onBack: () => void;
  onRelinked: () => void;
  autoDownload?: boolean;
}) {
  const remote = useRemoteBookState(doc.id);
  const autoStartedFor = useRef<string | null>(null);

  // Tapping a book stored on a reachable paired device starts downloading immediately and opens when ready.
  // The full Download page appears only when the other device can't be reached (or after a cancel/failure).
  useEffect(() => {
    if (!autoDownload || !remote.syncEnabled || remote.unreachableReason) return;
    if (autoStartedFor.current === doc.id) return;
    if (remote.active || remote.error || remote.download?.state === "canceled" || remote.download?.state === "done") return;
    autoStartedFor.current = doc.id;
    remote.start();
  }, [autoDownload, doc.id, remote]);

  const progressText =
    remote.download?.state === "checking"
      ? "Checking file…"
      : remote.download?.state === "queued"
        ? "Waiting in download queue…"
        : remote.waitingMessage
          ? remote.waitingMessage
          : remote.download?.state === "connecting"
            ? "Connecting…"
            : remote.percent !== null
              ? `Downloading… ${remote.percent}%`
              : "Downloading…";

  const showReachableLoading = remote.active && !remote.waitingMessage && !remote.error;

  return (
    <div className="flex h-full flex-col bg-bg">
      <CaptionStrip />
      <div className="grid min-h-0 flex-1 place-items-center overflow-y-auto px-4 py-8">
        <div className="flex w-full max-w-sm flex-col items-center text-center">
          <div className="relative mb-4">
            <DocumentCover doc={doc} className="aspect-[2/3] w-28 rounded-[5px] opacity-85 shadow-md" />
            <RemoteBookBadge documentId={doc.id} className="absolute inset-x-1.5 top-1.5 justify-center" />
          </div>

          <h1 className="font-serif text-[20px] font-medium leading-snug">
            <bdi dir="auto">{doc.title}</bdi>
          </h1>
          {doc.author && (
            <p className="mt-0.5 text-[13px] text-muted">
              <bdi dir="auto">{doc.author}</bdi>
            </p>
          )}

          {showReachableLoading ? (
            <>
              <div role="status" aria-live="polite" className="mt-4 w-full space-y-2">
                {remote.percent !== null ? (
                  <Progress value={remote.percent / 100} className="h-1.5" />
                ) : (
                  <div className="flex justify-center">
                    <Spinner className="size-4 text-accent" />
                  </div>
                )}
                <p className="text-[13px] tabular-nums text-muted">{progressText}</p>
              </div>
              <div className="mt-5 flex flex-wrap justify-center gap-2">
                <Button onClick={onBack}>Go back</Button>
                <Button variant="secondary" onClick={remote.cancel}>
                  <X /> Cancel
                </Button>
              </div>
            </>
          ) : (
            <>
              <p className="mt-2 text-[13px] text-muted">
                {remote.waitingMessage
                  ? remote.waitingMessage
                  : remote.unreachableReason
                    ? remote.unreachableReason
                    : "This book's file is on another device. Download a copy to open it here."}
              </p>

              {remote.active && (
                <div role="status" aria-live="polite" className="mt-4 w-full space-y-1.5">
                  {remote.percent !== null && <Progress value={remote.percent / 100} className="h-1.5" />}
                  <p className="text-[12px] tabular-nums text-muted">{progressText}</p>
                </div>
              )}

              {remote.error && (
                <p role="alert" className="mt-3 rounded-lg border border-border bg-surface px-3 py-2 text-[13px] text-fg">
                  {remote.error}
                </p>
              )}

              <div className="mt-5 flex flex-wrap justify-center gap-2">
                <Button onClick={onBack}>Go back</Button>
                {remote.active ? (
                  <Button variant="secondary" onClick={remote.cancel}>
                    <X /> Cancel
                  </Button>
                ) : (
                  <Button variant="primary" disabled={!remote.syncEnabled} onClick={remote.start}>
                    <CloudDownload /> {remote.error ? "Try again" : "Download"}
                  </Button>
                )}
              </div>

              <Button
                variant="link"
                size="sm"
                className="mt-3"
                onClick={async () => {
                  await relinkDocument(doc);
                  const fresh = await api.getDocument(doc.id);
                  if (!fresh.remoteOnly && !fresh.missing) onRelinked();
                }}
              >
                <Link /> Locate file…
              </Button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
