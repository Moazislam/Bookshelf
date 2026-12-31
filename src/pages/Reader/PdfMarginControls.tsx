import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { Button, Slider } from "@/components/ui";
import { useReader } from "@/features/reading/store";
import { api } from "@/services/api";
import { useSettings } from "@/stores/settings";

const MAX_TRIM = 20;

export function PdfMarginControls({ bookId }: { bookId: string }) {
  const trim = useSettings((s) => s.values["reading.sideTrim"]?.[bookId] ?? 0);
  const available = useReader((s) => Boolean(s.engine?.detectMargin));
  const scan = useRef<AbortController | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [message, setMessage] = useState("");

  const cancel = useCallback((notice = "") => {
    const active = scan.current;
    if (!active) return;
    scan.current = null;
    active.abort();
    setProgress(null);
    setMessage(notice);
  }, []);

  useLayoutEffect(() => {
    const unsubscribe = useReader.subscribe((current, previous) => {
      if (
        current.doc?.id !== previous.doc?.id ||
        current.pdf !== previous.pdf ||
        current.engine?.detectMargin !== previous.engine?.detectMargin
      ) {
        cancel();
      }
    });
    return () => {
      unsubscribe();
      const active = scan.current;
      scan.current = null;
      active?.abort();
    };
  }, [cancel]);

  const detect = async () => {
    const { doc, engine } = useReader.getState();
    if (scan.current || doc?.id !== bookId || !engine?.detectMargin) return;
    const initialTrim = useSettings.getState().values["reading.sideTrim"]?.[bookId];
    const request = new AbortController();
    scan.current = request;
    setMessage("");
    setProgress({ done: 0, total: 0 });

    try {
      const margin = await engine.detectMargin(request.signal, (done, total) => {
        if (scan.current === request) setProgress({ done, total });
      });
      if (scan.current !== request) return;
      if (!Number.isInteger(margin) || margin < 0 || margin > MAX_TRIM) throw new RangeError("Invalid PDF margin trim");

      // A library relink can replace the file without changing the document ID.
      const current = await api.getDocument(bookId);
      if (scan.current !== request) return;
      if (current.remoteOnly || current.missing || current.contentHash !== doc.contentHash) {
        setMessage("The PDF changed. Reopen it before detecting margins.");
        return;
      }

      const { set, values } = useSettings.getState();
      const trims = values["reading.sideTrim"];
      if (trims?.[bookId] !== initialTrim) return;
      set("reading.sideTrim", { ...trims, [bookId]: margin });
      setMessage(margin ? `Margins trimmed to ${margin}%.` : "No clear margins detected. Adjust the slider manually.");
    } catch (error) {
      if (scan.current !== request) return;
      setMessage(
        error instanceof Error && error.name === "AbortError"
          ? "Margin scan canceled."
          : "Could not detect margins. Try again or adjust the slider.",
      );
    } finally {
      if (scan.current === request) {
        scan.current = null;
        setProgress(null);
      }
    }
  };

  const progressText = progress?.total ? `Scanned ${progress.done} of ${progress.total} pages` : "Scanning pages…";

  return (
    <div className="space-y-2">
      <label className="block text-[13px]">
        Trim side margins · {trim}%
        <Slider
          className="my-2 block"
          min={0}
          max={MAX_TRIM}
          value={trim}
          onChange={(value) => {
            cancel();
            setMessage("");
            const { set, values } = useSettings.getState();
            set("reading.sideTrim", { ...values["reading.sideTrim"], [bookId]: value });
          }}
        />
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          className="max-md:min-h-11"
          disabled={!available && !progress}
          onClick={() => (progress ? cancel("Margin scan canceled.") : void detect())}
        >
          {progress ? "Cancel" : "Detect margins"}
        </Button>
        {progress && (
          <span
            role="progressbar"
            dir="auto"
            aria-label="Scanning PDF margins"
            aria-valuemin={0}
            aria-valuemax={progress.total || undefined}
            aria-valuenow={progress.total ? progress.done : undefined}
            aria-valuetext={progressText}
            className="text-[12px] tabular-nums text-muted"
          >
            {progressText}
          </span>
        )}
      </div>
      <p role="status" dir="auto" className={progress || !message ? "sr-only" : "text-[12px] text-muted"}>
        {progress ? "Scanning PDF margins." : message}
      </p>
      <p dir="auto" className="text-[12px] text-muted">
        Detection checks the entire PDF and saves the trim for this book. Use Fit width after trimming, or set trim to zero to see the full
        page. Trimming pauses in landscape rotation and presentations.
      </p>
    </div>
  );
}
