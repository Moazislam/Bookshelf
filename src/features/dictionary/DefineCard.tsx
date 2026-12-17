import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Download, ExternalLink } from "lucide-react";
import { toast } from "sonner";
import { api, errorMessage, isTauri, type DictionaryEntry } from "@/services/api";
import { downloadLanguagePack, refreshLanguages, useLanguages } from "@/stores/languages";
import { useReader, type PendingSelection } from "@/features/reading/store";
import type { ReaderFrameDoubleClick } from "@/features/reading/engines/readerFrame";
import { restoreReaderFocus } from "@/features/reading/cardFocus";
import { BackPriority } from "@/hooks/useBackHandler";
import { Button, Progress, Skeleton } from "@/components/ui";
import { Sheet, usePhoneLayout } from "@/components/ui/Sheet";
import { cn, formatBytes } from "@/utils";
import { DICTIONARY_LANGUAGE_NAMES, pickDictionaryLanguage, singleWord, type DictionaryLanguage } from "./language";
import { useDefine, type DefineRequest } from "./store";

const WIKTIONARY_URL = /^https:\/\/en\.wiktionary\.org\/wiki\//;
const CARD_WIDTH = 320;
const CARD_MAX_HEIGHT = 340;
const CARD_GAP = 10;
const VIEWPORT_MARGIN = 8;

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
    return () => {
      alive = false;
    };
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
      <p className="text-[13px] text-muted">
        The {name} dictionary is not installed. It downloads once ({formatBytes(sizeBytes)}) and then works offline.
      </p>
      {download ? (
        <div className="flex items-center gap-3" role="status" aria-label={`Downloading the ${name} dictionary`}>
          <Progress value={fraction} className="flex-1" />
          <span className="w-9 text-end text-[12px] tabular-nums text-muted">{Math.round(fraction * 100)}%</span>
        </div>
      ) : (
        <Button size="sm" disabled={busy} onClick={start}>
          <Download /> Download {name} dictionary
        </Button>
      )}
    </div>
  );
}

function EntryView({ entry, rtl, word }: { entry: DictionaryEntry; rtl: boolean; word: string }) {
  return (
    <section className="space-y-1.5">
      {entry.part && <p className="text-[11px] text-subtle">Part of the compound “{word}”</p>}
      <div className="flex flex-wrap items-baseline gap-x-2">
        <h3 dir={rtl ? "rtl" : undefined} lang={rtl ? "ar" : undefined} className="font-serif text-xl font-medium leading-tight">
          {entry.headword}
        </h3>
        {entry.ipa && (
          <span className="text-[13px] text-muted" dir="ltr">
            {entry.ipa}
          </span>
        )}
      </div>
      <p className="text-[12px] italic text-muted">{entry.pos}</p>
      <ol className="list-decimal space-y-1 ps-5 text-[13px] marker:text-subtle">
        {entry.senses.map((sense, i) => (
          <li key={i}>{sense}</li>
        ))}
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
      <div className="min-h-0 overflow-y-auto overscroll-contain">
        {/* Reserve space for a typical result inside the scrollable area. */}
        <div className="min-h-24 space-y-3">
          {lookup.status === "loading" && (
            <div className="space-y-2" role="status" aria-label="Looking up">
              <Skeleton className="h-6 w-32" />
              <Skeleton className="h-3.5 w-full" />
              <Skeleton className="h-3.5 w-4/5" />
            </div>
          )}
          {lookup.status === "ready" &&
            entries.map((entry, i) => (
              <div key={i} className={cn(i > 0 && "border-t border-border pt-3")}>
                <EntryView entry={entry} rtl={rtl} word={request.word} />
              </div>
            ))}
          {lookup.status === "none" && (
            <p className="text-[13px] text-muted">
              No entry for “{request.word}” in the {DICTIONARY_LANGUAGE_NAMES[lang]} dictionary.
            </p>
          )}
          {lookup.status === "unavailable" && (
            <p className="text-[13px] text-muted">The {DICTIONARY_LANGUAGE_NAMES[lang]} dictionary isn't available yet.</p>
          )}
          {lookup.status === "missing" && <DownloadPrompt lang={lang} sizeBytes={lookup.sizeBytes} />}
          {lookup.status === "error" && <p className="text-[13px] text-danger">{lookup.message}</p>}
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1">
        {first ? (
          <Button size="sm" variant="ghost" className="-ms-2.5" onClick={() => void openWiktionary(first.wiktionaryUrl)}>
            <ExternalLink /> View on Wiktionary
          </Button>
        ) : (
          <span />
        )}
        <span className="whitespace-nowrap text-[11px] text-subtle">Wiktionary, CC BY-SA 4.0</span>
      </div>
    </div>
  );
}

function useDismissOnDesktop() {
  const close = useDefine((s) => s.close);
  const selected = useReader((s) => s.selection);
  // The selection going away (a click elsewhere in the book) closes the card.
  useEffect(() => {
    if (!selected) close();
  }, [selected, close]);
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (!(event.target as Element | null)?.closest?.("[data-define-card]")) close();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      // Frame keys are re-dispatched on window itself, where only this stops the reader's listener.
      event.stopImmediatePropagation();
      close();
    };
    const frameDocument =
      useReader.getState().doc?.format === "docx"
        ? document.querySelector<HTMLIFrameElement>("[data-reader-surface] iframe")?.contentDocument
        : null;
    document.addEventListener("pointerdown", onPointerDown, true);
    frameDocument?.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      frameDocument?.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [close]);
}

function FloatingCard({ request, lang }: { request: DefineRequest; lang: DictionaryLanguage }) {
  useDismissOnDesktop();
  const card = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    card.current?.focus({ preventScroll: true });
    // The selection toolbar is remounted when Define closes.
    return () => queueMicrotask(() => restoreReaderFocus(request.returnFocus, "[data-define-trigger]"));
  }, [request]);
  const [viewport, setViewport] = useState(() => ({ width: window.innerWidth, height: window.innerHeight }));
  useEffect(() => {
    const onResize = () => setViewport({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const { rect } = request;
  const top = Math.max(VIEWPORT_MARGIN, rect.y + rect.h + CARD_GAP);
  const bottom = Math.max(VIEWPORT_MARGIN, viewport.height - rect.y + CARD_GAP);
  const above = viewport.height - bottom - VIEWPORT_MARGIN;
  const below = viewport.height - top - VIEWPORT_MARGIN;
  const flip = below < CARD_MAX_HEIGHT && above > below;
  const maxHeight = Math.max(0, Math.min(CARD_MAX_HEIGHT, flip ? above : below));
  const width = Math.max(0, Math.min(CARD_WIDTH, viewport.width - 2 * VIEWPORT_MARGIN));
  const left = Math.min(Math.max(VIEWPORT_MARGIN, rect.x + rect.w / 2 - width / 2), viewport.width - width - VIEWPORT_MARGIN);
  return (
    <div
      ref={card}
      data-define-card=""
      data-reader-annotation=""
      role="dialog"
      aria-label="Define"
      tabIndex={-1}
      style={{ left, width, maxHeight, ...(flip ? { bottom } : { top }) }}
      className="fixed z-50 flex flex-col overflow-y-auto overscroll-contain rounded-xl border border-border bg-surface p-3.5 shadow-lg animate-scale-in focus:outline-none"
      onMouseDown={(e) => e.preventDefault()}
    >
      <DefineContent request={request} lang={lang} />
    </div>
  );
}

const WORD_EDGE = 6;

/** Desktop: a double-click on a word opens its definition. */
function useDoubleClickDefine() {
  const phone = usePhoneLayout();
  useEffect(() => {
    if (phone || !window.matchMedia("(pointer: fine)").matches) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const openWordAt = (x: number, y: number, selection: PendingSelection | null) => {
      const word = selection && singleWord(selection.text);
      if (!selection || !word) return;
      const { rect } = selection;
      if (x < rect.x - WORD_EDGE || x > rect.x + rect.w + WORD_EDGE || y < rect.y - WORD_EDGE || y > rect.y + rect.h + WORD_EDGE) return;
      const reader = useReader.getState();
      if (reader.selection !== selection) reader.set({ activeHighlight: null, selection });
      useDefine.getState().open({ word, rect });
    };
    const onDouble = (event: MouseEvent) => {
      if ((event.target as Element | null)?.closest("[data-reader-annotation]")) return;
      clearTimeout(timer);
      const { clientX, clientY } = event;
      // The other engines capture selection in a timeout after mouseup.
      timer = setTimeout(() => openWordAt(clientX, clientY, useReader.getState().selection), 120);
    };
    const onFrameDouble = (event: Event) => {
      clearTimeout(timer);
      const { x, y, selection } = (event as CustomEvent<ReaderFrameDoubleClick>).detail;
      openWordAt(x, y, selection);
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
  useEffect(() => {
    if (request) void refreshLanguages();
  }, [request]);
  const lang = useMemo(() => pickDictionaryLanguage(language, request?.word ?? ""), [language, request?.word]);
  if (phone) {
    // The sheet stays mounted so it can animate out with its last contents.
    return (
      <Sheet
        open={Boolean(request)}
        title="Define"
        backPriority={BackPriority.selection}
        onOpenChange={(open) => !open && close()}
        onEscapeKeyDown={(event) => event.stopPropagation()}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          restoreReaderFocus(request?.returnFocus ?? null, "[data-define-trigger]");
        }}
      >
        {request && <DefineContent request={request} lang={lang} />}
      </Sheet>
    );
  }
  return request ? <FloatingCard request={request} lang={lang} /> : null;
}
