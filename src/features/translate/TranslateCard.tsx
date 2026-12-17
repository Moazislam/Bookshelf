import { Picker } from "@/components/ui/Picker";
import { useEffect, useMemo, useState } from "react";
import { ArrowRight, Copy, Download, RotateCw } from "lucide-react";
import { toast } from "sonner";
import { create } from "zustand";
import { errorMessage } from "@/services/api";
import { BackPriority, useBackHandler } from "@/hooks/useBackHandler";
import { downloadLanguagePack, refreshLanguages, useLanguages } from "@/stores/languages";
import { useSetting, useSettings } from "@/stores/settings";
import { useReader } from "@/features/reading/store";
import { currentReaderFocus, restoreReaderFocus } from "@/features/reading/cardFocus";
import { Button, Popover, PopoverAnchor, PopoverContent, Progress, Skeleton } from "@/components/ui";
import { Sheet, usePhoneLayout } from "@/components/ui/Sheet";
import { formatBytes } from "@/utils";
import { pickFrom, pickTo } from "./detectLanguage";
import {
  LANGUAGES,
  MAX_CHARS,
  TranslateError,
  languageName,
  requiredPacks,
  splitParagraphs,
  translateParagraphs,
  type Lang,
} from "./translator";

interface TranslateRequest {
  /** Changes with every request, so the card starts fresh. */
  seq: number;
  text: string;
  /** The selection, in viewport pixels. */
  rect: { x: number; y: number; w: number; h: number };
  docId: string;
  /** The book's `language` metadata. */
  language: string | null;
  returnFocus: HTMLElement | null;
}

const useTranslateCard = create<{ request: TranslateRequest | null }>(() => ({ request: null }));
let seq = 0;

export function openTranslate(request: Omit<TranslateRequest, "seq" | "returnFocus">) {
  useTranslateCard.setState({ request: { ...request, seq: ++seq, returnFocus: currentReaderFocus() } });
}

const close = () => useTranslateCard.setState({ request: null });

/** Translation of the reader's selection: a popover by the text on desktop, a bottom sheet on phones. */
export function TranslateCard() {
  const request = useTranslateCard((s) => s.request);
  const docId = useReader((s) => s.doc?.id);
  const phone = usePhoneLayout();
  const open = Boolean(request && request.docId === docId);
  useEffect(() => close, []);
  useBackHandler(open && !phone, close, BackPriority.overlay);
  const returnFocus = (event: Event) => {
    event.preventDefault();
    restoreReaderFocus(request?.returnFocus ?? null);
  };

  if (phone) {
    return (
      <Sheet
        open={open}
        title="Translate"
        onOpenChange={(next) => !next && close()}
        onEscapeKeyDown={(event) => event.stopPropagation()}
        onCloseAutoFocus={returnFocus}
      >
        {request && <TranslatePanel key={request.seq} request={request} />}
      </Sheet>
    );
  }
  if (!open || !request) return null;
  const { x, y, w, h } = request.rect;
  const anchor = { current: { getBoundingClientRect: () => DOMRect.fromRect({ x, y, width: w, height: h }) } };
  return (
    <Popover open onOpenChange={(next) => !next && close()}>
      <PopoverAnchor virtualRef={anchor} />
      <PopoverContent
        key={request.seq}
        side="bottom"
        sideOffset={10}
        collisionPadding={8}
        data-back-managed=""
        aria-label="Translate"
        onEscapeKeyDown={(event) => event.stopPropagation()}
        onCloseAutoFocus={returnFocus}
        className="flex w-[22rem] max-w-[calc(100vw-1rem)] flex-col"
      >
        <TranslatePanel request={request} />
      </PopoverContent>
    </Popover>
  );
}

type Result = { key: string; paragraphs: string[]; done: boolean; error?: string };

function TranslatePanel({ request }: { request: TranslateRequest }) {
  const books = useSetting("translate.books");
  const lastTo = useSetting("translate.lastTo");
  const [{ from, to }, setLangs] = useState(() => {
    const saved = books[request.docId];
    const from = pickFrom({ saved: saved?.from, metadata: request.language, text: request.text });
    return { from, to: pickTo(from, saved?.to, lastTo) };
  });
  const choose = (next: { from: Lang; to: Lang }) => {
    setLangs(next);
    const settings = useSettings.getState();
    settings.set("translate.books", { ...settings.values["translate.books"], [request.docId]: next });
    settings.set("translate.lastTo", next.to);
  };
  // Picking the other side's language swaps the two.
  const setFrom = (value: Lang) => choose({ from: value, to: value === to ? from : to });
  const setTo = (value: Lang) => choose({ from: value === from ? to : from, to: value });

  const packs = useLanguages((s) => s.packs);
  const downloads = useLanguages((s) => s.downloads);
  useEffect(() => {
    if (!useLanguages.getState().packs) void refreshLanguages();
  }, []);
  const needed = requiredPacks(from, to);
  const missing = packs ? needed.filter((id) => !packs.some((pack) => pack.id === id && pack.installed)) : null;
  const ready = missing?.length === 0;

  const { paragraphs, truncated } = useMemo(() => splitParagraphs(request.text), [request.text]);
  const [result, setResult] = useState<Result | null>(null);
  const [attempt, setAttempt] = useState(0);
  const key = `${from}>${to}#${attempt}`;
  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    const update = (patch: (r: Result) => Result) => setResult((r) => (r?.key === key ? patch(r) : r));
    setResult({ key, paragraphs: [], done: false });
    translateParagraphs(paragraphs, from, to, {
      signal: controller.signal,
      onParagraph: (index, text) =>
        update((r) => {
          const next = [...r.paragraphs];
          next[index] = text;
          return { ...r, paragraphs: next };
        }),
    }).then(
      (done) => update((r) => ({ ...r, paragraphs: done.paragraphs, done: true })),
      (error) => {
        if (error instanceof TranslateError && error.code === "cancelled") return;
        // A pack deleted since the status was read: show the download offer again.
        if (error instanceof TranslateError && error.code === "missing-pack") void refreshLanguages();
        update((r) => ({ ...r, done: true, error: errorMessage(error) }));
      },
    );
    return () => controller.abort();
  }, [ready, key, from, to, paragraphs]);

  const current = result?.key === key ? result : null;
  const output = current?.paragraphs.filter((p) => p !== undefined) ?? [];
  const copy = () => {
    void navigator.clipboard.writeText(output.join("\n\n"));
    toast.success("Copied to clipboard");
  };

  return (
    <div className="flex flex-col gap-2.5 md:min-h-0">
      <div className="flex shrink-0 items-center gap-1.5">
        <LanguageSelect label="Translate from" value={from} onChange={setFrom} />
        <ArrowRight className="size-3.5 shrink-0 text-subtle rtl:-scale-x-100" aria-hidden="true" />
        <LanguageSelect label="Translate to" value={to} onChange={setTo} />
      </div>

      <div
        className="md:max-h-[min(45vh,20rem)] md:min-h-0 md:overflow-y-auto md:overscroll-contain"
        aria-live="polite"
        aria-busy={ready && !current?.done}
      >
        <div className="min-h-24">
          {missing === null ? (
            <Placeholder />
          ) : missing.length > 0 ? (
            <PackOffer from={from} to={to} missing={missing} downloads={downloads} />
          ) : current?.error ? (
            <div className="flex flex-col items-start gap-2">
              <p className="text-[13px] text-danger">Could not translate. {current.error}</p>
              <Button size="sm" variant="secondary" onClick={() => setAttempt((n) => n + 1)}>
                <RotateCw />
                Try again
              </Button>
            </div>
          ) : (
            <div dir={to === "ar" ? "rtl" : "ltr"} lang={to} className="space-y-2 text-[14px] leading-relaxed text-fg select-text">
              {output.map((text, index) => (
                <p key={index}>{text}</p>
              ))}
              {!current?.done && (output.length ? <Skeleton className="h-3.5 w-2/3" /> : <Placeholder />)}
            </div>
          )}
        </div>
      </div>

      <div className="flex min-h-7 shrink-0 items-center justify-between gap-2">
        <p className="min-w-0 text-[11px] text-subtle">
          Translated on this device{truncated && ` · first ${MAX_CHARS.toLocaleString()} characters`}
        </p>
        <Button variant="ghost" size="sm" onClick={copy} disabled={!current?.done || Boolean(current.error) || !output.length}>
          <Copy />
          Copy
        </Button>
      </div>
    </div>
  );
}

function LanguageSelect({ label, value, onChange }: { label: string; value: Lang; onChange: (value: Lang) => void }) {
  return (
    <Picker
      title={label}
      value={value}
      onChange={onChange}
      className="flex-1 gap-1 px-2 text-[13px]"
      options={LANGUAGES.map((language) => ({ id: language.code, label: language.name }))}
    />
  );
}

function Placeholder() {
  return (
    <div className="space-y-2 pt-1" aria-hidden="true">
      <Skeleton className="h-3.5 w-full" />
      <Skeleton className="h-3.5 w-11/12" />
      <Skeleton className="h-3.5 w-3/5" />
    </div>
  );
}

function PackOffer({
  from,
  to,
  missing,
  downloads,
}: {
  from: Lang;
  to: Lang;
  missing: string[];
  downloads: Record<string, { received: number; total: number }>;
}) {
  const packs = useLanguages((s) => s.packs) ?? [];
  const [error, setError] = useState<string | null>(null);
  const wanted = packs.filter((pack) => missing.includes(pack.id));
  const active = wanted.find((pack) => downloads[pack.id]);
  const progress = active ? downloads[active.id] : null;
  const start = async () => {
    setError(null);
    try {
      for (const id of missing) await downloadLanguagePack(id);
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  const names = wanted.map((pack) => pack.label);
  return (
    <div className="flex flex-col items-start gap-2.5">
      <p className="text-[13px] leading-relaxed text-muted">
        {languageName(from)} to {languageName(to)} needs the {names.join(" and ")} language {names.length > 1 ? "packs" : "pack"} (
        {formatBytes(wanted.reduce((sum, pack) => sum + pack.sizeBytes, 0))}). It stays on this device, so translation works offline.
      </p>
      {active ? (
        <div className="w-full space-y-1.5">
          <Progress value={progress?.total ? progress.received / progress.total : 0} />
          <p className="text-[11px] tabular-nums text-subtle">
            {active.label} · {progress?.total ? `${formatBytes(progress.received)} of ${formatBytes(progress.total)}` : "Starting…"}
            {wanted.length > 1 && ` · ${wanted.indexOf(active) + 1} of ${wanted.length}`}
          </p>
        </div>
      ) : (
        <Button size="sm" variant="primary" onClick={start}>
          <Download />
          Download
        </Button>
      )}
      {error && <p className="text-[12px] text-danger">{error}</p>}
    </div>
  );
}
