import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { BookOpenText, Copy, Headphones, Languages, MessageSquare, Sparkles, StickyNote, Trash } from "lucide-react";
import { openInspect } from "@/features/assistant/store";
import { openTranslate } from "@/features/translate/TranslateCard";
import { toast } from "sonner";
import { reportAction } from "@/features/feedback/report";
import { api, errorMessage } from "@/services/api";
import { androidHaptic, isAndroidApp } from "@/services/androidSystem";
import { BackPriority, useBackHandler } from "@/hooks/useBackHandler";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import { useReader, HIGHLIGHT_COLORS, isCustomColor, swatchOf, type PendingSelection } from "./store";
import { deleteReaderHighlight } from "./readerDeletion";
import { ColorWheel } from "./ColorWheel";
import { parentFrameRect } from "./engines/readerFrame";
import { useDefine } from "@/features/dictionary/store";
import { singleWord } from "@/features/dictionary/language";
import { useSetting, useSettings } from "@/stores/settings";
import { Button, Textarea, Tooltip } from "@/components/ui";
import { Sheet, usePhoneLayout } from "@/components/ui/Sheet";
import { cn } from "@/utils";
import type { Highlight, HighlightColor } from "@/types";
import { motionTiming } from "@/utils/motion";

const highlightMotionEvent = "bookshelf:highlight-motion";
type HighlightMotionRequest = { highlight: Highlight; motion: "sweep" | "pulse" };

function requestHighlightMotion(highlight: Highlight, motion: HighlightMotionRequest["motion"]) {
  window.dispatchEvent(new CustomEvent<HighlightMotionRequest>(highlightMotionEvent, { detail: { highlight, motion } }));
}

export function jumpToHighlight(highlight: Highlight) {
  const engine = useReader.getState().engine;
  if (!engine) return;
  engine.goToHighlight(highlight);
  requestHighlightMotion(highlight, "pulse");
}

function highlightDirection(text: string) {
  // Let the browser find the first strong directional character in a mixed quote.
  const sample = document.createElement("bdi");
  sample.dir = "auto";
  sample.hidden = true;
  sample.textContent = text;
  document.body.append(sample);
  const direction = getComputedStyle(sample).direction;
  sample.remove();
  return direction;
}

function sweepTextMark(mark: HTMLElement, host: HTMLElement, box: DOMRect, keyframes: Keyframe[], timing: KeyframeAnimationOptions) {
  const doc = mark.ownerDocument;
  const background = doc.defaultView?.getComputedStyle(mark).backgroundColor;
  const previous = mark.style.backgroundColor;
  const fragments = Array.from(mark.getClientRects(), (fragment) => {
    const rect = parentFrameRect(fragment, doc);
    const overlay = document.createElement("span");
    Object.assign(overlay.style, {
      position: "absolute",
      pointerEvents: "none",
      borderRadius: "2px",
      left: `${rect.left - box.left}px`,
      top: `${rect.top - box.top}px`,
      width: `${rect.width}px`,
      height: `${rect.height}px`,
      background,
    });
    host.append(overlay);
    return { overlay, animation: overlay.animate(keyframes, timing) };
  });
  mark.style.backgroundColor = "transparent";
  let restored = false;
  const restore = () => {
    if (restored) return;
    restored = true;
    mark.style.backgroundColor = previous;
    for (const { overlay, animation } of fragments) {
      overlay.remove();
      animation.cancel();
    }
  };
  void Promise.all(fragments.map(({ animation }) => animation.finished)).then(restore, restore);
  return restore;
}

export function HighlightMotion({ surface }: { surface: RefObject<HTMLElement | null> }) {
  const reduced = useReducedMotion();
  useEffect(() => {
    const host = surface.current;
    if (!host?.animate || reduced) return;
    let stop = () => {};
    const onMotion = (event: Event) => {
      const { highlight, motion } = (event as CustomEvent<HighlightMotionRequest>).detail;
      const doc = useReader.getState().doc;
      if (!doc || doc.id !== highlight.documentId) return;
      stop();
      const id = CSS.escape(highlight.id);
      const selector = `.pdf-hl-layer [data-hl="${id}"], .bs-hl[data-id="${id}"]`;
      const contents = doc.format === "docx" ? host.querySelector("iframe")?.contentDocument : null;
      const cleanups: (() => void)[] = [];
      const textCleanups: (() => void)[] = [];
      const endTextSweep = () => textCleanups.forEach((cleanup) => cleanup());
      let frame = 0;
      const check = () => {
        const box = host.getBoundingClientRect();
        const marks = [...host.querySelectorAll<HTMLElement>(selector), ...(contents?.querySelectorAll<HTMLElement>(selector) ?? [])];
        const visible = marks.filter((el) => {
          const rect = parentFrameRect(el.getBoundingClientRect(), el.ownerDocument);
          return (
            rect.width > 0 &&
            rect.height > 0 &&
            rect.right > box.left &&
            rect.left < box.right &&
            rect.bottom > box.top &&
            rect.top < box.bottom
          );
        });
        if (!visible.length) return;
        stopWatching();
        const timing = motionTiming(host);
        if (motion === "pulse") timing.duration *= 2;
        const rtl = motion === "sweep" && highlightDirection(highlight.text) === "rtl";
        const keyframes =
          motion === "pulse"
            ? [{ opacity: 1 }, { opacity: 0.4 }, { opacity: 1 }]
            : [{ clipPath: rtl ? "inset(0 0 0 100%)" : "inset(0 100% 0 0)" }, { clipPath: "inset(0)" }];
        for (const el of visible) {
          // Inline marks contain the glyphs themselves. Sweep a temporary paint layer so the text stays readable.
          if (motion === "sweep" && el.matches("mark")) textCleanups.push(sweepTextMark(el, host, box, keyframes, timing));
          else {
            const animation = el.animate(keyframes, timing);
            cleanups.push(() => animation.cancel());
          }
        }
        if (textCleanups.length) host.addEventListener("scroll", endTextSweep, { capture: true, once: true });
      };
      const schedule = () => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(check);
      };
      const observer = new MutationObserver(schedule);
      const timeout = window.setTimeout(() => stopWatching(), 1500);
      const stopWatching = () => {
        clearTimeout(timeout);
        cancelAnimationFrame(frame);
        observer.disconnect();
        host.removeEventListener("scroll", schedule, true);
      };
      stop = () => {
        stopWatching();
        host.removeEventListener("scroll", endTextSweep, true);
        endTextSweep();
        cleanups.forEach((cleanup) => cleanup());
      };
      observer.observe(host, { childList: true, subtree: true });
      if (contents) observer.observe(contents, { childList: true, subtree: true });
      host.addEventListener("scroll", schedule, { capture: true, passive: true });
      schedule();
    };
    window.addEventListener(highlightMotionEvent, onMotion);
    return () => {
      window.removeEventListener(highlightMotionEvent, onMotion);
      stop();
    };
  }, [surface, reduced]);
  return null;
}

/** Position a floating panel above (or below) a viewport rect, clamped to the window. */
function useFloating(rect: { x: number; y: number; w: number; h: number } | undefined) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    if (!rect || !ref.current) return;
    const el = ref.current.getBoundingClientRect();
    let top = rect.y - el.height - 10;
    if (top < 60) top = rect.y + rect.h + 10;
    const left = Math.min(Math.max(8, rect.x + rect.w / 2 - el.width / 2), window.innerWidth - el.width - 8);
    setPos({ left, top: Math.min(top, window.innerHeight - el.height - 8) });
  }, [rect?.x, rect?.y, rect?.w, rect?.h]);
  return { ref, style: pos ? { left: pos.left, top: pos.top } : { left: -9999, top: -9999 } };
}

const DOT = "size-11 shrink-0 rounded-full border-2 border-surface shadow-sm transition-shadow max-md:active:brightness-90 md:size-6";
const RECENT_CUSTOM = 3;

function ColorDots({
  value,
  inline,
  action,
  onPick,
}: {
  value?: HighlightColor;
  inline?: boolean;
  action?: string;
  onPick: (c: HighlightColor) => void;
}) {
  const saved = useSetting("reading.customHighlightColors");
  const [wheel, setWheel] = useState(false);
  const recent = saved.filter(isCustomColor).slice(0, RECENT_CUSTOM);
  const customs = value && isCustomColor(value) && !recent.includes(value) ? [value, ...recent] : recent;
  const pickCustom = (color: `#${string}`) => {
    setWheel(false);
    useSettings.getState().set("reading.customHighlightColors", [color, ...recent.filter((c) => c !== color)].slice(0, RECENT_CUSTOM));
    onPick(color);
  };
  return (
    <div className="relative flex flex-wrap items-center justify-center gap-1">
      {[...HIGHLIGHT_COLORS, ...customs].map((c) => (
        <Tooltip key={c} content={isCustomColor(c) ? c : c[0].toUpperCase() + c.slice(1)} side="top">
          <button
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onPick(c)}
            aria-label={`Highlight ${c}`}
            className={cn(DOT, value === c && "ring-2 ring-fg/50")}
            style={{ background: swatchOf(c) }}
          />
        </Tooltip>
      ))}
      <Tooltip content="More colours" side="top">
        <button
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setWheel((open) => !open)}
          aria-label="More colours"
          aria-expanded={wheel}
          className={cn(DOT, wheel && "ring-2 ring-fg/50")}
          style={{
            background:
              "radial-gradient(closest-side, #fff 15%, transparent), conic-gradient(from 90deg, #f00, #ff0, #0f0, #0ff, #00f, #f0f, #f00)",
          }}
        />
      </Tooltip>
      {wheel && (
        <ColorWheel initial={customs[0] ?? "#f28c28"} inline={inline} action={action} onPick={pickCustom} onClose={() => setWheel(false)} />
      )}
    </div>
  );
}

export function SelectionPopover({ onReadAloud }: { onReadAloud?: (selection: PendingSelection) => void }) {
  const selection = useReader((s) => s.selection);
  const doc = useReader((s) => s.doc);
  const engine = useReader((s) => s.engine);
  const set = useReader((s) => s.set);
  const lastColor = useReader((s) => s.lastColor);
  const assistantEnabled = useSetting("assistant.enabled");
  const phone = usePhoneLayout();
  const { ref, style } = useFloating(selection?.rect);
  // A quick double tap on a colour must not save the same selection twice.
  const creating = useRef(false);
  const dismiss = () => {
    engine?.clearSelection?.();
    window.getSelection()?.removeAllRanges();
    set({ selection: null });
  };
  useBackHandler(Boolean(selection), dismiss, BackPriority.selection);
  const defining = useDefine((s) => s.request !== null);
  if (!selection || !doc || defining) return null;
  const word = singleWord(selection.text);
  // Android's selection toolbar floats above the WebView, even over a modal.
  // Keep the captured text and geometry, but release the range before opening.
  const releaseForLookup = phone || isAndroidApp();

  const create = async (color: HighlightColor, withComment = false) => {
    if (creating.current) return;
    creating.current = true;
    try {
      const h = await api.createHighlight({
        documentId: doc.id,
        locator: selection.locator,
        label: selection.label,
        anchor: selection.anchor,
        text: selection.text,
        color,
        sortKey: selection.sortKey,
      });
      const highlights = [...useReader.getState().highlights, h].sort((a, b) => a.sortKey - b.sortKey);
      set({ highlights, selection: null, lastColor: color, activeHighlight: withComment ? { id: h.id, rect: selection.rect } : null });
      requestHighlightMotion(h, "sweep");
      engine?.clearSelection?.();
      void androidHaptic();
    } catch (e) {
      toast.error("Could not save highlight", { description: errorMessage(e), action: reportAction("Could not save highlight", e) });
    } finally {
      creating.current = false;
    }
  };

  // Leave room for native selection handles. Use the opposite edge when space is tight.
  return (
    <div
      ref={ref}
      data-reader-annotation=""
      style={
        phone
          ? selection.rect.y + selection.rect.h + 280 < window.innerHeight
            ? { top: selection.rect.y + selection.rect.h + 48, bottom: "auto" }
            : selection.rect.y > window.innerHeight / 2
              ? { top: "calc(env(safe-area-inset-top, 0px) + 3.5rem)", bottom: "auto" }
              : undefined
          : style
      }
      className="fixed z-50 flex items-center gap-1 rounded-xl border border-border bg-surface p-1.5 shadow-lg max-md:inset-x-2 max-md:bottom-[calc(max(env(safe-area-inset-bottom,0px),var(--reader-footer-h,0px))+0.5rem)] max-md:mx-auto max-md:w-[min(24rem,calc(100%-1rem))] max-md:max-h-[65dvh] max-md:overflow-y-auto max-md:flex-wrap max-md:justify-center max-md:motion-safe:animate-scale-in md:animate-scale-in"
      onMouseDown={(e) => e.preventDefault()}
    >
      {doc.format === "cbz" || doc.format === "pptx" ? null : (
        <div role="group" aria-label="Highlight selected text" className="max-md:w-full max-md:border-b max-md:border-border max-md:pb-2">
          <p className="mb-1 text-center text-sm font-medium md:hidden">Highlight</p>
          <ColorDots inline={phone} onPick={(c) => create(c)} />
        </div>
      )}
      <span className="mx-1 hidden h-5 w-px bg-border md:block" />
      <Tooltip content="Highlight & comment" side="top">
        <Button variant="ghost" size="icon-sm" onClick={() => create(lastColor, true)} aria-label="Highlight and add comment">
          <MessageSquare />
        </Button>
      </Tooltip>
      {word && (
        <Tooltip content="Define" side="top">
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() => {
              if (releaseForLookup) dismiss();
              useDefine.getState().open({ word, rect: selection.rect });
            }}
            data-define-trigger=""
            aria-label="Define"
          >
            <BookOpenText />
          </Button>
        </Tooltip>
      )}
      {doc.format === "cbz" || doc.format === "pptx" ? null : (
        <Tooltip content="Translate" side="top">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Translate"
            onClick={() => {
              if (releaseForLookup) dismiss();
              else set({ selection: null });
              openTranslate({ text: selection.text, rect: selection.rect, docId: doc.id, language: doc.language });
            }}
          >
            <Languages />
          </Button>
        </Tooltip>
      )}
      {assistantEnabled && doc.format !== "cbz" && doc.format !== "pptx" && !word && selection.text.trim().length >= 8 && (
        <Tooltip content="Inspect passage" side="top">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Inspect passage"
            onClick={() => {
              if (releaseForLookup) dismiss();
              else set({ selection: null });
              openInspect({
                text: selection.text,
                rect: selection.rect,
                docId: doc.id,
                docTitle: doc.title,
                language: doc.language,
              });
            }}
          >
            <Sparkles />
          </Button>
        </Tooltip>
      )}
      {onReadAloud && (
        <Tooltip content="Read aloud" side="top">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Read selection aloud"
            onClick={() => {
              onReadAloud(selection);
              dismiss();
            }}
          >
            <Headphones />
          </Button>
        </Tooltip>
      )}
      <Tooltip content="Copy" side="top">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Copy"
          onClick={() => {
            void navigator.clipboard.writeText(selection.text).then(
              () => toast.success("Copied to clipboard"),
              () => toast.error("Could not copy the selection"),
            );
            if (phone) dismiss();
            else set({ selection: null });
          }}
        >
          <Copy />
        </Button>
      </Tooltip>
    </div>
  );
}

export function HighlightPopover({ onAddNote }: { onAddNote: (highlightId: string) => void }) {
  const active = useReader((s) => s.activeHighlight);
  const highlights = useReader((s) => s.highlights);
  const set = useReader((s) => s.set);
  const h = highlights.find((x) => x.id === active?.id);
  const [comment, setComment] = useState("");
  const phone = usePhoneLayout();
  const { ref, style } = useFloating(active?.rect);
  useEffect(() => setComment(h?.comment ?? ""), [h?.id, h?.comment]);

  const update = async (color?: HighlightColor, c?: string) => {
    if (!h) return;
    try {
      const updated = await api.updateHighlight(h.id, color, c);
      set({ highlights: useReader.getState().highlights.map((x) => (x.id === h.id ? updated : x)) });
    } catch (e) {
      toast.error("Could not update highlight", { description: errorMessage(e) });
    }
  };
  // "Saved automatically": every way of closing keeps a typed comment.
  const dismiss = () => {
    if (comment !== (h?.comment ?? "")) void update(undefined, comment);
    set({ activeHighlight: null });
  };
  useBackHandler(Boolean(active && h), dismiss, BackPriority.selection);
  // Phones keep the Sheet mounted while it closes: it shows its cached contents during the
  // exit (including a swipe-down release), so the same root element is returned below.
  if (!active || !h)
    return phone ? (
      <Sheet open={false} title="Highlight" onOpenChange={() => {}}>
        {null}
      </Sheet>
    ) : null;

  const controls = (
    <>
      {/* pt-1: the phone sheet scrolls, so it would clip the selected dot's ring. */}
      <div className="flex flex-wrap items-center justify-between gap-y-1 pt-1">
        <ColorDots value={h.color} inline={phone} action="Apply" onPick={(c) => update(c)} />
        <div className="flex">
          <Tooltip content="Add a note" side="top">
            <Button variant="ghost" size="icon-sm" onClick={() => onAddNote(h.id)} aria-label="Add a note">
              <StickyNote />
            </Button>
          </Tooltip>
          <Tooltip content="Delete highlight" side="top">
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={() => deleteReaderHighlight(h)}
              aria-label="Delete highlight"
              className="hover:text-danger"
            >
              <Trash />
            </Button>
          </Tooltip>
        </div>
      </div>
      <Textarea
        dir="auto"
        value={comment}
        onChange={(e) => setComment(e.target.value)}
        onBlur={() => comment !== (h.comment ?? "") && update(undefined, comment)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
            void update(undefined, comment);
            set({ activeHighlight: null });
          }
          if (e.key === "Escape") dismiss();
        }}
        placeholder="Add a comment…"
        className="mt-2.5 min-h-16 text-[13px]"
        autoFocus={!phone && !h.comment}
      />
      <p className="mt-1.5 text-[11px] text-subtle">
        Saved automatically
        <span className="hidden md:inline">
          {" "}
          · <bdi dir="ltr">Ctrl+Enter</bdi> to close
        </span>
      </p>
    </>
  );
  if (phone)
    return (
      <Sheet open title="Highlight" onOpenChange={(open) => !open && dismiss()}>
        {controls}
      </Sheet>
    );
  return (
    <div
      ref={ref}
      data-reader-annotation=""
      style={style}
      className="fixed z-50 w-72 rounded-xl border border-border bg-surface p-3 shadow-lg animate-scale-in"
    >
      {controls}
    </div>
  );
}
