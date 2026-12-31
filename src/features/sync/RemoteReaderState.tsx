import { CloudDownload, Link, X } from "lucide-react";
import { DocumentCover } from "@/components/library/DocumentCover";
import { CaptionStrip } from "@/components/layout/WindowControls";
import { Button, Progress } from "@/components/ui";
import { relinkDocument } from "@/features/documents/actions";
import { api } from "@/services/api";
import type { Document } from "@/types";
import { RemoteBookBadge, useRemoteBookState } from "./RemoteBookBadge";

export function RemoteReaderState({ doc, onBack, onRelinked }: { doc: Document; onBack: () => void; onRelinked: () => void }) {
  const remote = useRemoteBookState(doc.id);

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
          <p className="mt-2 text-[13px] text-muted">
            {remote.syncEnabled
              ? "This book's file is on another device. Download a copy to open it here."
              : "Turn on device sync in Settings > Devices to download a copy of this book."}
          </p>

          {remote.active && (
            <div role="status" aria-live="polite" className="mt-4 w-full space-y-1.5">
              {remote.percent !== null && <Progress value={remote.percent / 100} className="h-1.5" />}
              <p className="text-[12px] tabular-nums text-muted">
                {remote.download?.state === "checking"
                  ? "Checking file…"
                  : remote.waitingMessage
                    ? remote.waitingMessage
                    : remote.download?.state === "connecting"
                      ? "Connecting…"
                      : remote.percent !== null
                        ? `Downloading… ${remote.percent}%`
                        : "Downloading…"}
              </p>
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
                <CloudDownload /> Download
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
        </div>
      </div>
    </div>
  );
}
