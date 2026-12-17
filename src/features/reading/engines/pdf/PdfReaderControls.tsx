import { useState } from "react";
import { Presentation, Printer, Redo2, RotateCcw, RotateCw, Undo2 } from "lucide-react";
import { Button, IconButton, Switch } from "@/components/ui";
import { useSettings } from "@/stores/settings";
import type { ReaderEngine } from "../../store";

export function PdfHistoryControls({ history }: { history: ReaderEngine["history"] }) {
  return (
    <>
      {history?.back && (
        <IconButton label="Back to previous position" shortcut="Alt+←" onClick={history.back}>
          <Undo2 className="rtl:-scale-x-100" />
        </IconButton>
      )}
      {history?.forward && (
        <IconButton label="Forward again" shortcut="Alt+→" onClick={history.forward}>
          <Redo2 className="rtl:-scale-x-100" />
        </IconButton>
      )}
    </>
  );
}

export function PdfPageBox({ page, total, jump }: { page: number; total: number; jump: (page: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <span dir="ltr" className="inline-flex items-center gap-1 text-[12px] tabular-nums">
      <input
        aria-label="Go to page"
        className="h-7 min-w-8 rounded border border-border bg-surface px-1 text-center text-[13px] text-fg transition-colors focus:outline-none focus:border-accent/70 focus:ring-3 focus:ring-ring/40 md:h-6 md:text-[12px]"
        style={{ width: `${Math.max(3, String(total).length + 1)}ch` }}
        inputMode="numeric"
        value={draft ?? page}
        onFocus={(e) => e.currentTarget.select()}
        onBlur={() => setDraft(null)}
        onChange={(e) => setDraft(e.target.value.replace(/\D/g, ""))}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            const target = Number(draft ?? page);
            if (target >= 1 && target <= total) jump(target);
            e.currentTarget.blur();
          } else if (e.key === "Escape") {
            e.stopPropagation();
            e.currentTarget.blur();
          }
        }}
      />
      <span aria-label={`${total} pages`}>/ {total}</span>
    </span>
  );
}

export function PdfDisplayControls({
  engine,
  onPresent,
  canPrint,
}: {
  engine: ReaderEngine | null;
  onPresent: () => void;
  canPrint: boolean;
}) {
  const spread = useSettings((s) => s.values["reading.pdfSpread"]);
  const cover = useSettings((s) => s.values["reading.pdfCoverPage"]);
  const rtl = useSettings((s) => s.values["reading.pdfRightToLeft"]);
  const set = useSettings((s) => s.set);
  return (
    <div className="space-y-2">
      <label className="flex min-h-8 items-center justify-between gap-3">
        Two-page spread
        <Switch checked={spread} onChange={(value) => set("reading.pdfSpread", value)} label="Two-page spread" />
      </label>
      {spread && (
        <>
          <label className="flex min-h-8 items-center justify-between gap-3">
            Cover page on its own
            <Switch checked={cover} onChange={(value) => set("reading.pdfCoverPage", value)} label="Cover page on its own" />
          </label>
          <label className="flex min-h-8 items-center justify-between gap-3">
            Right-to-left spreads
            <Switch checked={rtl} onChange={(value) => set("reading.pdfRightToLeft", value)} label="Right-to-left spreads" />
          </label>
        </>
      )}
      <div className="flex items-center justify-between border-t border-border pt-2">
        Rotation
        <span className="flex gap-1">
          <IconButton label="Rotate counterclockwise" shortcut="Ctrl+Shift+R" onClick={() => engine?.rotate?.(-1)}>
            <RotateCcw />
          </IconButton>
          <IconButton label="Rotate clockwise" shortcut="Ctrl+R" onClick={() => engine?.rotate?.(1)}>
            <RotateCw />
          </IconButton>
        </span>
      </div>
      <Button variant="ghost" className="w-full justify-start" disabled={!engine} onClick={onPresent}>
        <Presentation /> Presentation mode
      </Button>
      {canPrint && (
        <Button variant="ghost" className="w-full justify-start" disabled={!engine?.print} onClick={() => engine?.print?.()}>
          <Printer /> Print
        </Button>
      )}
    </div>
  );
}
