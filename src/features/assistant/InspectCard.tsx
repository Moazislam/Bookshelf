import { useEffect, useMemo, useState } from "react";
import { BookOpenText, Check, Copy, MessageSquareText, StickyNote } from "lucide-react";
import { toast } from "sonner";
import { Button, Popover, PopoverAnchor, PopoverContent } from "@/components/ui";
import { RollingNumber } from "@/components/ui/RollingNumber";
import { Sheet, usePhoneLayout } from "@/components/ui/Sheet";
import { restoreReaderFocus } from "@/features/reading/cardFocus";
import { useReader } from "@/features/reading/store";
import { BackPriority, useBackHandler } from "@/hooks/useBackHandler";
import { api, errorMessage, type DictionaryEntry } from "@/services/api";
import { refreshLanguages, useLanguages } from "@/stores/languages";
import { useSetting } from "@/stores/settings";
import { cn } from "@/utils";
import { analyzeSelection } from "./answer";
import { AssistantEmblem } from "./AssistantEmblem";
import { closeInspect, useAssistant, type InspectRequest } from "./store";

type TermLookupState =
  | { status: "idle" }
  | { status: "loading"; term: string }
  | { status: "ready"; term: string; entries: DictionaryEntry[] }
  | { status: "missing"; term: string }
  | { status: "none"; term: string };

/**
 * Deterministic selection inspector: Popover near selection on desktop, bottom Sheet on phones.
 * Mirrors TranslateCard's focus restoration, BackPriority, and Escape isolation.
 */
export function InspectCard({ onAskInPanel }: { onAskInPanel?: (prompt: string) => void }) {
  const request = useAssistant((s) => s.inspect);
  const docId = useReader((s) => s.doc?.id);
  const phone = usePhoneLayout();
  const open = Boolean(request && request.docId === docId);

  useEffect(() => closeInspect, []);
  useBackHandler(open && !phone, closeInspect, BackPriority.overlay);

  const returnFocus = (event: Event) => {
    event.preventDefault();
    restoreReaderFocus(request?.returnFocus ?? null);
  };

  if (phone) {
    return (
      <Sheet
        open={open}
        title="Inspect passage"
        onOpenChange={(next) => !next && closeInspect()}
        onEscapeKeyDown={(event) => event.stopPropagation()}
        onCloseAutoFocus={returnFocus}
      >
        {request && <InspectPanel key={request.seq} request={request} onAskInPanel={onAskInPanel} />}
      </Sheet>
    );
  }
  if (!open || !request) return null;
  const { x, y, w, h } = request.rect;
  const anchor = { current: { getBoundingClientRect: () => DOMRect.fromRect({ x, y, width: w, height: h }) } };

  return (
    <Popover open onOpenChange={(next) => !next && closeInspect()}>
      <PopoverAnchor virtualRef={anchor} />
      <PopoverContent
        key={request.seq}
        side="bottom"
        sideOffset={10}
        collisionPadding={8}
        data-back-managed=""
        aria-label="Inspect passage"
        onEscapeKeyDown={(event) => event.stopPropagation()}
        onCloseAutoFocus={returnFocus}
        className="flex w-[22rem] max-w-[calc(100vw-1rem)] flex-col"
      >
        <InspectPanel request={request} onAskInPanel={onAskInPanel} />
      </PopoverContent>
    </Popover>
  );
}

function InspectPanel({ request, onAskInPanel }: { request: InspectRequest; onAskInPanel?: (prompt: string) => void }) {
  const wpm = useSetting("assistant.wpm");
  const packs = useLanguages((s) => s.packs);
  const [lookup, setLookup] = useState<TermLookupState>({ status: "idle" });
  const [copied, setCopied] = useState(false);
  const [saving, setSaving] = useState(false);

  const analysis = useMemo(
    () => analyzeSelection(request.text, { wpm, docTitle: request.docTitle, docLanguage: request.language }),
    [request.text, request.docTitle, request.language, wpm],
  );

  useEffect(() => {
    if (!packs) void refreshLanguages().catch(() => {});
  }, [packs]);

  const inspectTerm = async (term: string) => {
    if (lookup.status !== "idle" && lookup.term === term) {
      setLookup({ status: "idle" });
      return;
    }
    const currentPacks = useLanguages.getState().packs;
    const dictEn = currentPacks?.find((p) => p.id === "dict-en" && p.kind === "dictionary");
    if (dictEn && !dictEn.installed) {
      setLookup({ status: "missing", term });
      return;
    }
    setLookup({ status: "loading", term });
    try {
      const entries = await api.dictionaryLookup("en", term);
      setLookup(entries.length ? { status: "ready", term, entries } : { status: "none", term });
    } catch {
      setLookup({ status: "missing", term });
    }
  };

  const copy = () => {
    void navigator.clipboard.writeText(analysis.copyText).then(
      () => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
      },
      () => toast.error("Could not copy passage analysis"),
    );
  };

  const saveAsNote = async () => {
    if (saving) return;
    setSaving(true);
    try {
      await api.createNote({
        documentId: request.docId,
        title: analysis.noteTitle,
        body: analysis.noteBody,
      });
      toast.success("Saved to Notes");
    } catch (e) {
      toast.error("Could not save note", { description: errorMessage(e) });
    } finally {
      setSaving(false);
    }
  };

  const askInPanel = () => {
    const query = analysis.keywords.length ? analysis.keywords.slice(0, 4).join(" ") : request.text.slice(0, 80);
    closeInspect();
    onAskInPanel?.(query);
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <AssistantEmblem size="sm" />
        <div className="min-w-0">
          <div className="text-[13px] font-semibold leading-tight text-fg">Passage analysis</div>
          <div className="text-[11px] text-subtle">Deterministic rules · 0 MB · English</div>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-1.5">
        <div className="rounded-lg border border-border/80 bg-surface-2/80 px-2.5 py-1.5">
          <div className="text-[10px] font-medium text-subtle">Words</div>
          <div className="text-[14px] font-semibold text-fg">
            <RollingNumber value={analysis.words.toLocaleString()} />
          </div>
          <div className="text-[10px] text-muted">
            {analysis.sentences} {analysis.sentences === 1 ? "sentence" : "sentences"}
          </div>
        </div>
        <div className="rounded-lg border border-border/80 bg-surface-2/80 px-2.5 py-1.5">
          <div className="text-[10px] font-medium text-subtle">Read time</div>
          <div className="text-[14px] font-semibold text-fg">
            <RollingNumber value={analysis.readLabel} />
          </div>
          <div className="truncate text-[10px] text-muted">{analysis.readabilityLabel}</div>
        </div>
      </div>

      {analysis.keySentences.length > 0 && (
        <div className="space-y-1">
          <div className="text-[11px] font-medium text-subtle">Key takeaways</div>
          <ul className="space-y-1 text-[12px] leading-relaxed text-fg">
            {analysis.keySentences.map((sentence, idx) => (
              <li key={idx} className="flex items-start gap-1.5">
                <span aria-hidden="true" className="mt-1.5 size-1.5 shrink-0 rounded-full bg-accent/70" />
                <span className="min-w-0">
                  <bdi dir="auto">{sentence}</bdi>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {analysis.keywords.length > 0 && (
        <div className="space-y-1.5">
          <div className="flex items-center gap-1 text-[11px] font-medium text-subtle">
            <BookOpenText className="size-3" aria-hidden="true" />
            <span>Key terms (tap to define offline)</span>
          </div>
          <div className="flex flex-wrap gap-1">
            {analysis.keywords.map((term) => {
              const selected = lookup.status !== "idle" && lookup.term === term;
              return (
                <button
                  key={term}
                  type="button"
                  onClick={() => void inspectTerm(term)}
                  className={cn(
                    "rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors",
                    selected
                      ? "border-accent bg-accent text-accent-fg"
                      : "border-border bg-surface-2 text-muted hover:border-accent/40 hover:bg-accent-soft hover:text-accent",
                  )}
                >
                  <bdi dir="auto">{term}</bdi>
                </button>
              );
            })}
          </div>

          {lookup.status !== "idle" && (
            <div className="rounded-lg border border-border bg-surface-2/80 p-2 text-[12px] leading-relaxed">
              {lookup.status === "loading" && <span className="text-muted">Looking up “{lookup.term}”…</span>}
              {lookup.status === "ready" && (
                <div>
                  <span className="font-semibold text-fg">{lookup.entries[0].headword}</span>{" "}
                  <span className="italic text-muted">({lookup.entries[0].pos})</span>
                  <p className="mt-0.5 text-fg">{lookup.entries[0].senses[0]}</p>
                </div>
              )}
              {lookup.status === "none" && <span className="text-muted">No entry for “{lookup.term}” in the English dictionary.</span>}
              {lookup.status === "missing" && (
                <span className="text-muted">Install the offline English dictionary pack in Settings → Library to define words here.</span>
              )}
            </div>
          )}
        </div>
      )}

      {analysis.englishWarning && <p className="text-[11px] text-subtle">Readability and key-term rules are tuned for English passages.</p>}

      <div className="flex flex-wrap items-center justify-between gap-1.5 border-t border-border/80 pt-2">
        {onAskInPanel ? (
          <Button size="sm" variant="secondary" onClick={askInPanel}>
            <MessageSquareText /> Ask in book
          </Button>
        ) : (
          <span />
        )}
        <div className="flex items-center gap-1">
          <Button size="sm" variant="ghost" disabled={saving} onClick={() => void saveAsNote()}>
            <StickyNote /> Note
          </Button>
          <Button size="sm" variant="ghost" onClick={copy}>
            {copied ? <Check className="text-success" /> : <Copy />} {copied ? "Copied" : "Copy"}
          </Button>
        </div>
      </div>
    </div>
  );
}
