import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowDown, RotateCcw, BookOpen, Check, Copy, ScanText, Search, Settings, StickyNote, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button, Tooltip } from "@/components/ui";
import { usePhoneLayout } from "@/components/ui/Sheet";
import { useReader } from "@/features/reading/store";
import { api, errorMessage } from "@/services/api";
import { useOcr } from "@/services/ocr";
import { useLibrary } from "@/stores/library";
import { useUI } from "@/stores/ui";
import { cn } from "@/utils";
import { ChatWelcome } from "./ChatWelcome";
import { AssistantEmblem } from "./AssistantEmblem";
import { calculateReadingTime, formatReadingTimeExport, type ReadingSpeed } from "./calculators";
import { CitedAnswer } from "./CitedAnswer";
import { useJumpToCitation } from "./citations";
import { MetricGrid } from "./MetricGrid";
import { PromptComposer } from "./PromptComposer";
import { RuleTrace } from "./RuleTrace";
import { runAssistantQuery } from "./runtime";
import { GLOBAL_THREAD_KEY, useAssistant } from "./store";
import type { AssistantAction, AssistantScope, AssistantTurn } from "./types";

function suggestedReplies({ response, documentId, context }: AssistantTurn) {
  const replies = response.morePassages?.length ? ["Show more passages"] : [];
  if (!documentId) return replies;
  if (response.readingCalc?.target === "book") return ["Finish in 7 days", "20 minutes a day"];
  if (response.intent === "summarize" && response.citations.length > 1) return ["Make it shorter", "How long to finish?"];
  if (response.intent === "qa" && response.citations.length) return [...replies, "Who wrote it?", "Summarize this book"];
  if (context?.request.kind === "chat" && context.request.topic === "details") return ["Summarize this book", "How long to finish?"];
  return replies;
}

function UserMessage({ query }: { query: string }) {
  return (
    <div className="flex justify-end pb-1">
      <div className="max-w-[88%] whitespace-pre-wrap rounded-[20px] rounded-ee-md bg-accent-soft px-4 py-2.5 text-sm leading-relaxed text-fg [overflow-wrap:anywhere]">
        <bdi dir="auto">{query}</bdi>
      </div>
    </div>
  );
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard.writeText(text).then(
      () => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1600);
      },
      () => toast.error("Could not copy answer"),
    );
  };
  return (
    <Button variant="ghost" size="sm" onClick={copy} className="h-7 px-2 text-[12px] text-muted hover:text-fg">
      {copied ? <Check className="text-success" /> : <Copy />}
      <span>{copied ? "Copied" : "Copy"}</span>
    </Button>
  );
}

const TurnCard = memo(function TurnCard({
  turn,
  mode,
  compact,
  onRunPrompt,
  onJump,
}: {
  turn: AssistantTurn;
  mode: "reader" | "global";
  compact: boolean;
  onRunPrompt: (prompt: string) => void;
  onJump?: () => void;
}) {
  const navigate = useNavigate();
  const jumpToCitation = useJumpToCitation(mode, onJump);
  const { response } = turn;
  const pace = turn.context?.request;
  const speed = useMemo<ReadingSpeed | undefined>(() => {
    if (pace?.kind !== "reading_time") return undefined;
    if (pace.customPph) return { unit: "pages/hr", value: pace.customPph };
    if (pace.customWpm) return { unit: "WPM", value: pace.customWpm };
  }, [pace]);
  const setSpeed = (next: ReadingSpeed) =>
    useAssistant.getState().setTurnSpeed(mode === "reader" && turn.documentId ? turn.documentId : GLOBAL_THREAD_KEY, turn.id, next);
  const [savingNote, setSavingNote] = useState(false);
  const readingCalc = response.readingCalc;
  const readingResult = useMemo(() => {
    if (!readingCalc) return null;
    if (!speed) return calculateReadingTime(readingCalc);
    return calculateReadingTime({
      ...readingCalc,
      ...(speed.unit === "WPM" ? { wpm: speed.value, customPph: undefined } : { customPph: speed.value }),
    });
  }, [readingCalc, speed]);
  const metrics = readingResult?.metrics ?? response.metrics;
  const { copyText, noteBody } = readingResult ? formatReadingTimeExport(response.title, readingResult) : response;
  const trace =
    speed && readingCalc && readingResult
      ? {
          ...response.trace,
          summary: `${readingResult.basis} · ${readingCalc.totalWords.toLocaleString()} words`,
          steps: response.trace.steps.map((step) => (step.label === "Speed basis" ? { ...step, detail: readingResult.basis } : step)),
        }
      : response.trace;
  const leadCitation = response.intent === "qa" && response.citations.length > 0 ? 1 : undefined;

  const runAction = (action: AssistantAction) => {
    switch (action.kind) {
      case "open_ocr":
        onJump?.();
        useOcr.getState().openDialog(action.documentId);
        break;
      case "open_settings":
        navigate("/settings", { state: { section: action.section } });
        break;
      case "open_search":
        if (mode === "reader") navigate("/library");
        useUI.getState().setSearchOpen(true);
        break;
      case "run_prompt":
        onRunPrompt(action.prompt);
        break;
      case "open_book":
        navigate(action.locator ? `/read/${action.documentId}?loc=${encodeURIComponent(action.locator)}` : `/read/${action.documentId}`);
        onJump?.();
        break;
    }
  };

  const saveAsNote = async () => {
    if (!noteBody || savingNote) return;
    setSavingNote(true);
    try {
      await api.createNote({
        documentId: turn.documentId,
        title: response.noteTitle ?? response.title,
        body: noteBody,
      });
      toast.success("Saved to Notes");
    } catch (e) {
      toast.error("Could not save note", { description: errorMessage(e) });
    } finally {
      setSavingNote(false);
    }
  };

  return (
    <article className="min-w-0 space-y-4 [overflow-wrap:anywhere] motion-safe:animate-[assistant-turn-in_var(--motion-normal)_var(--motion-ease)]">
      <UserMessage query={turn.query} />
      <div className="space-y-3">
        <div className="flex items-center gap-2.5">
          <AssistantEmblem size="sm" />
          <h3 className="min-w-0 font-serif text-[17px] font-medium leading-snug text-fg">
            <bdi dir="auto">{response.title}</bdi>
          </h3>
        </div>

        <CitedAnswer
          lead={readingResult?.lead ?? response.lead}
          bullets={response.bullets}
          citations={response.citations}
          leadCitation={leadCitation}
          showBookInSources={mode === "global"}
          onJump={jumpToCitation}
        />

        {metrics && metrics.length > 0 && (
          <MetricGrid metrics={metrics} speed={readingResult?.speed} compact={compact} onSpeedChange={setSpeed} />
        )}

        {response.terms && response.terms.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            <span className="text-[11px] font-medium text-subtle">Key terms:</span>
            {response.terms.map((term) => (
              <button
                key={term}
                type="button"
                onClick={() => onRunPrompt(`define ${term}`)}
                className="rounded-full border border-border bg-surface-2 px-2 py-0.5 text-[11px] font-medium text-muted transition-colors hover:border-accent/40 hover:bg-accent-soft hover:text-accent"
              >
                <bdi dir="auto">{term}</bdi>
              </button>
            ))}
          </div>
        )}

        {response.note && <p className="text-[12px] text-muted">{response.note}</p>}
        {response.englishWarning && (
          <p className="text-[11px] text-subtle">
            Built-in rules and readability calculators are tuned for English; keyword passage lookup still runs across scripts.
          </p>
        )}

        {response.actions && response.actions.length > 0 && (
          <div className="flex flex-wrap gap-1.5 pt-0.5">
            {response.actions.map((action, idx) => (
              <Button
                key={idx}
                size="sm"
                className="h-auto max-w-full whitespace-normal py-2 text-start [overflow-wrap:anywhere]"
                variant={action.kind === "open_ocr" ? "primary" : "secondary"}
                onClick={() => runAction(action)}
              >
                {action.kind === "open_ocr" && <ScanText />}
                {action.kind === "open_settings" && <Settings />}
                {action.kind === "open_search" && <Search />}
                {action.kind === "open_book" && <BookOpen />}
                <span>{action.label}</span>
              </Button>
            ))}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-2">
          {response.intent !== "chat" ? <RuleTrace trace={trace} /> : <span />}
          <div className="flex items-center gap-1">
            {noteBody && (
              <Button
                variant="ghost"
                size="sm"
                disabled={savingNote}
                onClick={() => void saveAsNote()}
                className="h-7 px-2 text-[12px] text-muted hover:text-fg"
              >
                <StickyNote />
                <span>Save as note</span>
              </Button>
            )}
            <CopyButton text={copyText} />
          </div>
        </div>
      </div>
    </article>
  );
});

/**
 * Shared conversation view for the reader dialog (`mode="reader"`)
 * and the global `/assistant` page (`mode="global"`).
 */
export function AssistantView({
  mode,
  initialPrompt,
  onJump,
}: {
  mode: "reader" | "global";
  initialPrompt?: string | null;
  onJump?: () => void;
}) {
  const readerDoc = useReader((s) => s.doc);
  const readerLocation = useReader((s) => s.location);
  const readerToc = useReader((s) => s.toc);
  const documents = useLibrary((s) => s.documents);
  const globalDocId = useAssistant((s) => s.globalDocId);
  const setGlobalDocId = useAssistant((s) => s.setGlobalDocId);
  const appendTurn = useAssistant((s) => s.appendTurn);
  const clearThread = useAssistant((s) => s.clearThread);
  const pendingReaderPrompt = useAssistant((s) => s.pendingReaderPrompt);
  const consumeReaderPrompt = useAssistant((s) => s.consumeReaderPrompt);

  const scopeKey = mode === "reader" && readerDoc ? readerDoc.id : GLOBAL_THREAD_KEY;
  const turns = useAssistant((s) => s.threads[scopeKey]) ?? [];
  const selectedGlobalDoc = useLibrary((s) => (mode === "global" && globalDocId ? (s.byId[globalDocId] ?? null) : null));

  const scope: AssistantScope = useMemo(
    () =>
      mode === "reader" && readerDoc
        ? { kind: "book", doc: readerDoc, location: readerLocation, toc: readerToc }
        : { kind: "library", doc: selectedGlobalDoc },
    [mode, readerDoc, readerLocation, readerToc, selectedGlobalDoc],
  );

  const [input, setInput] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const [failed, setFailed] = useState<{ query: string; message: string; scope: AssistantScope } | null>(null);
  const active = useRef<AbortController | null>(null);
  const busy = pending !== null;
  const scrollerRef = useRef<HTMLDivElement>(null);
  const [scrolledUp, setScrolledUp] = useState(false);
  const consumedInitial = useRef<string | null>(null);
  const seqRef = useRef(0);
  const stop = useCallback(() => {
    active.current?.abort();
    active.current = null;
    setPending(null);
    setFailed(null);
  }, []);

  const scrollToBottom = useCallback((smooth = true) => {
    const el = scrollerRef.current;
    if (!el || typeof el.scrollTo !== "function") return;
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" });
  }, []);

  const submit = useCallback(
    async (rawQuery: string, requestScope = scope) => {
      const q = rawQuery.trim();
      if (!q || active.current) return;
      const current = new AbortController();
      active.current = current;
      const runSeq = ++seqRef.current;
      setPending(q);
      setFailed(null);
      const previous = useAssistant.getState().threads[scopeKey]?.at(-1);
      try {
        const { documentId: targetDocId, context, ...response } = await runAssistantQuery(q, requestScope, previous, current.signal);
        if (current.signal.aborted) return;
        const citedDocIds = [...new Set(response.citations.map((cite) => cite.documentId).filter(Boolean))];
        appendTurn(scopeKey, {
          id: `${Date.now()}-${runSeq}`,
          query: q,
          context,
          documentId: targetDocId ?? (citedDocIds.length === 1 ? citedDocIds[0] : null),
          response,
          createdAt: Date.now(),
        });
      } catch (e) {
        if (!current.signal.aborted) setFailed({ query: q, message: errorMessage(e), scope: requestScope });
      } finally {
        if (active.current === current) {
          active.current = null;
          setPending(null);
        }
      }
    },
    [scope, scopeKey, appendTurn],
  );

  const latestId = turns.at(-1)?.id;
  useEffect(() => {
    // Keep the start of longer answers visible, including when the 30-turn window rolls over.
    const el = scrollerRef.current;
    if (!el || typeof el.scrollTo !== "function") return;
    const latest = el.querySelector<HTMLElement>("[data-messages] > :last-child");
    if (latest) el.scrollTo({ top: latest.offsetTop - 12, behavior: "auto" });
  }, [latestId, pending, failed]);

  // Pick up queued prompt handed off from InspectCard -> Ask tab
  useEffect(() => {
    if (mode !== "reader" || !readerDoc || pendingReaderPrompt?.docId !== readerDoc.id) return;
    const queued = consumeReaderPrompt(readerDoc.id);
    if (queued) {
      stop();
      void submit(queued);
    }
  }, [mode, readerDoc, pendingReaderPrompt, consumeReaderPrompt, submit, stop]);

  // Pick up deep-linked `?q=` query on /assistant
  useEffect(() => {
    if (!initialPrompt) {
      consumedInitial.current = null;
      return;
    }
    if (consumedInitial.current === initialPrompt) return;
    consumedInitial.current = initialPrompt;
    stop();
    void submit(initialPrompt);
  }, [initialPrompt, submit, stop]);

  const phone = usePhoneLayout();
  const compact = mode === "reader" && phone;
  const last = turns.at(-1);
  const followUps = !pending && !failed && last && last.context?.selectedId === (scope.doc?.id ?? null) ? suggestedReplies(last) : [];

  return (
    <div className={cn("flex min-h-0 flex-1 flex-col", mode === "global" && "h-full")}>
      {(turns.length > 0 || pending || failed) && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/70 py-1.5">
          <span className="text-[11px] font-medium text-subtle">
            {turns.length ? `${turns.length} ${turns.length === 1 ? "answer" : "answers"} · ` : ""}Session only
          </span>
          {scrolledUp && turns.length > 1 && (
            <button type="button" className="inline-flex items-center gap-1 text-xs text-accent" onClick={() => scrollToBottom(true)}>
              <ArrowDown className="size-3.5" />
              Latest
            </button>
          )}
          <Tooltip content="Clear conversation" side="left">
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-[11px] text-muted hover:text-fg"
              onClick={() => {
                stop();
                clearThread(scopeKey);
              }}
            >
              <Trash2 /> Clear
            </Button>
          </Tooltip>
        </div>
      )}

      <div
        ref={scrollerRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          setScrolledUp(el.scrollHeight - el.scrollTop - el.clientHeight > 120);
        }}
        className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain py-3"
      >
        {!turns.length && !pending && !failed ? (
          <ChatWelcome compact={compact} reader={mode === "reader"} doc={scope.doc ?? null} documents={documents} onSend={submit} />
        ) : (
          <div role="log" aria-label="Conversation" aria-live="polite" className="pb-2">
            <div data-messages className="space-y-8">
              {turns.map((turn) => (
                <TurnCard key={turn.id} turn={turn} mode={mode} compact={compact} onRunPrompt={submit} onJump={onJump} />
              ))}
              {pending && (
                <div className="space-y-3">
                  <UserMessage query={pending} />
                  <div role="status" className="flex items-center gap-2 text-sm text-muted">
                    <AssistantEmblem size="sm" busy />
                    Checking your books…
                  </div>
                </div>
              )}
              {failed && (
                <div className="space-y-3">
                  <UserMessage query={failed.query} />
                  <p role="alert" className="text-sm text-muted [overflow-wrap:anywhere]">
                    I couldn’t load that from your library. {failed.message}
                  </p>
                  <Button size="sm" variant="secondary" onClick={() => void submit(failed.query, failed.scope)}>
                    <RotateCcw />
                    Try again
                  </Button>
                </div>
              )}
            </div>
            {followUps.length > 0 && (
              <div className="mt-3 flex flex-wrap gap-2">
                {followUps
                  .filter((q) => q !== last?.query)
                  .map((q) => (
                    <button
                      key={q}
                      type="button"
                      onClick={() => void submit(q)}
                      className="rounded-full border border-accent/25 bg-surface px-3 py-2 text-xs font-medium text-accent transition-colors hover:bg-accent-soft"
                    >
                      {q}
                    </button>
                  ))}
              </div>
            )}
          </div>
        )}
      </div>

      <div className={cn("shrink-0 pt-2.5", mode === "reader" ? "pb-2" : "pb-4 pt-3")}>
        <PromptComposer
          mode={mode}
          value={input}
          onChange={setInput}
          onSubmit={(q) => void submit(q)}
          busy={busy}
          onStop={() => {
            if (pending && !input) setInput(pending);
            stop();
          }}
          placeholder={
            mode === "reader"
              ? "Ask about this book…"
              : selectedGlobalDoc
                ? `Ask about ${selectedGlobalDoc.title}, or type /…`
                : turns.length
                  ? "Ask a follow-up…"
                  : "Ask about your books…"
          }
          scopeLabel={mode === "reader" ? readerLocation?.label || readerDoc?.title : undefined}
          documents={mode === "global" ? documents : undefined}
          selectedDocId={mode === "global" ? globalDocId : undefined}
          onSelectDocId={mode === "global" ? setGlobalDocId : undefined}
        />
      </div>
    </div>
  );
}
