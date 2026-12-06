import { useEffect, useMemo, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Download, ExternalLink } from "lucide-react";
import { toast } from "sonner";
import { api, errorMessage, isTauri, type DictionaryEntry } from "@/services/api";
import { downloadLanguagePack, refreshLanguages, useLanguages } from "@/stores/languages";
import { useReader } from "@/features/reading/store";
import { BackPriority } from "@/hooks/useBackHandler";
import { Button, Progress, Skeleton } from "@/components/ui";
import { Sheet, usePhoneLayout } from "@/components/ui/Sheet";
import { cn, formatBytes } from "@/utils";
import { DICTIONARY_LANGUAGE_NAMES, pickDictionaryLanguage, singleWord, type DictionaryLanguage } from "./language";
import { useDefine, type DefineRequest } from "./store";

const WIKTIONARY_URL = /^https:\/\/en\.wiktionary\.org\/wiki\//;
const CARD_WIDTH = 320;
const CARD_MAX_HEIGHT = 340;

type Lookup =
  | { status: "loading" }
  | { status: "ready"; entries: DictionaryEntry[] }
  | { status: "none" }
  | { status: "unavailable" }
  | { status: "missing"; sizeBytes: number }
  | { status: "error"; message: string };

function useLookup(word: string, lang: DictionaryLanguage): Lookup {
  const packs = useLanguages((s) => s.packs);
  const packId = `dict-${lang}`;
  const pack = packs?.find((p) => p.id === packId && p.kind === "dictionary");
  const installed = pack?.installed ?? false;
  const [result, setResult] = useState<{ key: string; lookup: Lookup } | null>(null);
  const key = `${lang}\u0000${word}\u0000${installed}`;
  useEffect(() => {
    if (!installed) return;
    let alive = true;
    api.dictionaryLookup(lang, word).then(
      (entries) => alive && setResult({ key, lookup: entries.length ? { status: "ready", entries } : { status: "none" } }),
      (error) => alive && setResult({ key, lookup: { status: "error", message: errorMessage(error) } }),
    );
    return () => { alive = false; };
  }, [key, installed, lang, word]);
  if (!packs) return { status: "loading" };
  if (!pack) return { status: "unavailable" };
  if (!installed) return { status: "missing", sizeBytes: pack.sizeBytes };
  return result?.key === key ? result.lookup : { status: "loading" };
}

async function openWiktionary(url: string) {
  if (!WIKTIONARY_URL.test(url)) return;
  try {
    if (isTauri()) await openUrl(url);
    else window.open(url, "_blank", "noopener,noreferrer");
  } catch (error) {
    toast.error("Could not open Wiktionary", { description: errorMessage(error) });
  }
}

function DownloadPrompt({ lang, sizeBytes }: { lang: DictionaryLanguage; sizeBytes: number }) {
  const download = useLanguages((s) => s.downloads[`dict-${lang}`]);
  const busy = useLanguages((s) => Object.keys(s.downloads).length > 0);
  const name = DICTIONARY_LANGUAGE_NAMES[lang];
  const fraction = download && download.total > 0 ? download.received / download.total : 0;
  const start = async () => {
    try {
      await downloadLanguagePack(`dict-${lang}`);
    } catch (error) {
      toast.error("Could not download the dictionary", { description: errorMessage(error) });
    }
  };
  return (
    <div className="space-y-3">
      <p className="text-[13px] text-muted">The {name} dictionary is not installed. It downloads once ({formatBytes(sizeBytes)}) and then works offline.</p>
      {download ? (
        <div className="flex items-center gap-3" role="status" aria-label={`Downloading the ${name} dictionary`}>
          <Progress value={fraction} className="flex-1" />
          <span className="w-9 text-right text-[12px] tabular-nums text-muted">{Math.round(fraction * 100)}%</span>
        </div>
      ) : (
        <Button size="sm" disabled={busy} onClick={start}><Download /> Download {name} dictionary</Button>
      )}
    </div>
  );
}

function EntryView({ entry, rtl, word }: { entry: DictionaryEntry; rtl: boolean; word: string }) {
  return (
    <section className="space-y-1.5">
      {entry.part && <p className="text-[11px] text-subtle">Part of the compound “{word}”</p>}
      <div className="flex flex-wrap items-baseline gap-x-2">
        <h3 dir={rtl ? "rtl" : undefined} lang={rtl ? "ar" : undefined} className="font-serif text-xl font-medium leading-tight">{entry.headword}</h3>
        {entry.ipa && <span className="text-[13px] text-muted" dir="ltr">{entry.ipa}</span>}
      </div>
      <p className="text-[12px] italic text-muted">{entry.pos}</p>
      <ol className="list-decimal space-y-1 ps-5 text-[13px] marker:text-subtle">
        {entry.senses.map((sense, i) => <li key={i}>{sense}</li>)}
      </ol>
    </section>
  );
}

function DefineContent({ request, lang }: { request: DefineRequest; lang: DictionaryLanguage }) {
  const lookup = useLookup(request.word, lang);
  const rtl = lang === "ar";
  const entries = lookup.status === "ready" ? lookup.entries : [];
  const first = entries[0];
  return (
    <div className="flex min-h-0 flex-col gap-3">
      {/* Reserve the height of a typical result so the card does not jump when it loads. */}
      <div className="min-h-24 space-y-3 overflow-y-auto">
        {lookup.status === "loading" && (
          <div className="space-y-2" role="status" aria-label="Looking up">
            <Skeleton className="h-6 w-32" />
            <Skeleton className="h-3.5 w-full" />
            <Skeleton className="h-3.5 w-4/5" />
          </div>
        )}
        {lookup.status === "ready" && entries.map((entry, i) => (
          <div key={i} className={cn(i > 0 && "border-t border-border pt-3")}><EntryView entry={entry} rtl={rtl} word={request.word} /></div>
        ))}
        {lookup.status === "none" && <p className="text-[13px] text-muted">No entry for “{request.word}” in the {DICTIONARY_LANGUAGE_NAMES[lang]} dictionary.</p>}
        {lookup.status === "unavailable" && <p className="text-[13px] text-muted">The {DICTIONARY_LANGUAGE_NAMES[lang]} dictionary isn't available yet.</p>}
        {lookup.status === "missing" && <DownloadPrompt lang={lang} sizeBytes={lookup.sizeBytes} />}
        {lookup.status === "error" && <p className="text-[13px] text-danger">{lookup.message}</p>}
      </div>
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1">
        {first ? (
          <Button size="sm" variant="ghost" className="-ms-2.5" onClick={() => void openWiktionary(first.wiktionaryUrl)}>
            <ExternalLink /> View on Wiktionary
          </Button>
        ) : <span />}
        <span className="whitespace-nowrap text-[11px] text-subtle">Wiktionary, CC BY-SA 4.0</span>
      </div>
    </div>
  );
}

function useDismissOnDesktop(active: boolean) {
  const close = useDefine((s) => s.close);
  const selected = useReader((s) => s.selection);
  // The selection going away (a click elsewhere in the book) closes the card.
  useEffect(() => { if (active && !selected) close(); }, [active, selected, close]);
  useEffect(() => {
    if (!active) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!(event.target as Element | null)?.closest?.("[data-define-card]")) close();
    };
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") close(); };
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [active, close]);
}

function FloatingCard({ request, lang }: { request: DefineRequest; lang: DictionaryLanguage }) {
  useDismissOnDesktop(true);
  const { rect } = request;
  const below = rect.y + rect.h + 10;
  // Prefer below the word so it stays readable; flip above (anchored by its bottom edge, so growth
  // never covers the word) when there is no room.
  const flip = below + CARD_MAX_HEIGHT > window.innerHeight - 8 && rect.y - 10 - CARD_MAX_HEIGHT > 8;
  const left = Math.min(Math.max(8, rect.x + rect.w / 2 - CARD_WIDTH / 2), window.innerWidth - CARD_WIDTH - 8);
  return (
    <div
      data-define-card=""
      data-reader-annotation=""
      role="dialog"
      aria-label="Define"
      style={{ left, width: CARD_WIDTH, maxHeight: CARD_MAX_HEIGHT, ...(flip ? { bottom: window.innerHeight - rect.y + 10 } : { top: Math.max(8, Math.min(below, window.innerHeight - 8 - 140)) }) }}
      className="fixed z-50 flex flex-col overflow-hidden rounded-xl border border-border bg-surface p-3.5 shadow-lg animate-scale-in"
      onMouseDown={(e) => e.preventDefault()}
    >
      <DefineContent request={request} lang={lang} />
    </div>
  );
}

const WORD_EDGE = 6;

/** Desktop: a double-click on a word opens the card for the selection the reader already made. */
function useDoubleClickDefine() {
  const phone = usePhoneLayout();
  useEffect(() => {
    if (phone || !window.matchMedia("(pointer: fine)").matches) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const handle = (x: number, y: number, target?: Element | null) => {
      if (target?.closest("[data-reader-annotation]")) return;
      clearTimeout(timer);
      // The engines capture the selection in a timeout after mouseup; wait for it.
      timer = setTimeout(() => {
        const selection = useReader.getState().selection;
        const word = selection && singleWord(selection.text);
        if (!selection || !word) return;
        const { rect } = selection;
        if (x < rect.x - WORD_EDGE || x > rect.x + rect.w + WORD_EDGE || y < rect.y - WORD_EDGE || y > rect.y + rect.h + WORD_EDGE) return;
        useDefine.getState().open({ word, rect });
      }, 120);
    };
    const onDouble = (event: MouseEvent) => handle(event.clientX, event.clientY, event.target as Element | null);
    const onFrameDouble = (event: Event) => {
      const { x, y } = (event as CustomEvent<{ x: number; y: number }>).detail;
      handle(x, y);
    };
    document.addEventListener("dblclick", onDouble);
    window.addEventListener("bookshelf:dblclick", onFrameDouble);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("dblclick", onDouble);
      window.removeEventListener("bookshelf:dblclick", onFrameDouble);
    };
  }, [phone]);
}

/** Mounted once by the reader: the Define card and the double-click that opens it. */
export function DefineHost() {
  const request = useDefine((s) => s.request);
  const close = useDefine((s) => s.close);
  const language = useReader((s) => s.doc?.language);
  const phone = usePhoneLayout();
  useDoubleClickDefine();
  useEffect(() => close, [close]);
  useEffect(() => { if (request) void refreshLanguages(); }, [request]);
  const lang = useMemo(() => pickDictionaryLanguage(language, request?.word ?? ""), [language, request?.word]);
  if (phone) {
    // The sheet stays mounted so it can animate out with its last contents.
    return (
      <Sheet open={Boolean(request)} title="Define" backPriority={BackPriority.selection} onOpenChange={(open) => !open && close()}>
        {request && <DefineContent request={request} lang={lang} />}
      </Sheet>
    );
  }
  return request ? <FloatingCard request={request} lang={lang} /> : null;
}
