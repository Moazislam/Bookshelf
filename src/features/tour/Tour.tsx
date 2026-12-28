import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { api, errorMessage, isMobile } from "@/services/api";
import { toast } from "sonner";
import { X } from "lucide-react";
import { Button } from "@/components/ui";
import { BackPriority, useBackHandler } from "@/hooks/useBackHandler";
import { useLibrary } from "@/stores/library";
import { useSettings } from "@/stores/settings";
import { cn } from "@/utils";
import { placeCard, stepBody, type Rect } from "./steps";
import { findTarget, readerTourDue, tourContext, useTour, type TourRun } from "./useTour";

const PAD = 6;
const GLIDE = "duration-(--motion-normal) ease-(--motion-ease) motion-reduce:transition-none";

// Keep the coach above the shell, but yield to menus and dialogs opened from it.
const actionSurface = '[data-state]:is([role="dialog"],[role="menu"])';
const hasActionSurface = () => document.querySelector(actionSurface) !== null;
const subscribeActionSurface = (onChange: () => void) => {
  const observer = new MutationObserver(onChange);
  observer.observe(document.body, { childList: true, subtree: true });
  return () => observer.disconnect();
};

/** Small, non-blocking first-run card: bottom-right on desktop, above the tab bar on phones. */
function Welcome() {
  const act = useTour((s) => s.dismissWelcome);
  const start = useTour((s) => s.start);
  const titleId = useId();
  const [busy, setBusy] = useState(false);
  useBackHandler(true, act, BackPriority.overlay);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") act();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [act]);
  return (
    <div
      role="dialog"
      aria-labelledby={titleId}
      className="fixed inset-x-3 bottom-[calc(8.25rem+env(safe-area-inset-bottom,0px))] z-[80] rounded-xl border border-border bg-surface p-4 shadow-lg motion-safe:animate-slide-up md:inset-x-auto md:bottom-6 md:end-6 md:w-80"
    >
      <button
        onClick={act}
        aria-label="Close"
        className="absolute end-1.5 top-1.5 grid size-8 place-items-center rounded-md text-muted hover:bg-bg-subtle hover:text-fg max-md:size-11"
      >
        <X className="size-4" />
      </button>
      <h2 id={titleId} className="pe-8 font-serif text-[17px] font-medium">
        Welcome to BookShelf
      </h2>
      <p className="mt-1 text-[13px] text-muted">
        Open a sample, select a sentence, then find it in Highlights. Add your own books from Home.
      </p>
      {isMobile() && (
        <p className="mt-2 text-sm text-muted">
          Android backups are off. Before uninstalling, save your library in Settings &gt; Data &amp; backup and keep your book files
          separately.
        </p>
      )}
      <Button
        className="mt-3 w-full"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          try {
            const id = await api.openSample();
            await useLibrary.getState().loadAll();
            useTour.getState().sampleOpened();
            window.location.hash = "/read/" + id;
          } catch (e) {
            toast.error(errorMessage(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        Open The Night Library
      </Button>
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="ghost" className="max-md:min-h-11" onClick={act}>
          Skip
        </Button>
        <Button variant="primary" className="max-md:min-h-11" onClick={() => void start("library")}>
          Show me around
        </Button>
      </div>
    </div>
  );
}

function Coach({ run }: { run: TourRun }) {
  const act = useTour((s) => s.act);
  const step = run.steps[run.index];
  const last = run.index === run.steps.length - 1;
  const ctx = useMemo(() => tourContext(), []);
  const titleId = useId();
  const bodyId = useId();
  const cardRef = useRef<HTMLDivElement>(null);
  const [target, setTarget] = useState<Rect | null>(null);
  const [view, setView] = useState({ w: window.innerWidth, h: window.innerHeight });
  const [size, setSize] = useState({ w: 320, h: 180 });
  const paused = useSyncExternalStore(subscribeActionSurface, hasActionSurface);

  useBackHandler(!paused, () => act("back"), BackPriority.overlay);

  // Follow the target through scrolling, resizing and layout changes.
  useLayoutEffect(() => {
    const el = step.targets ? findTarget(step.targets) : null;
    el?.scrollIntoView({ block: "nearest", inline: "nearest" });
    let raf = 0;
    const measure = () => {
      raf = 0;
      const live = step.targets ? findTarget(step.targets) : null;
      setView({ w: window.innerWidth, h: window.innerHeight });
      if (!live) return setTarget(null);
      const r = live.getBoundingClientRect();
      setTarget({ x: r.left - PAD, y: r.top - PAD, w: r.width + PAD * 2, h: r.height + PAD * 2 });
    };
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(measure);
    };
    measure();
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, true);
    const ro = new ResizeObserver(schedule);
    if (el) ro.observe(el);
    ro.observe(document.documentElement);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
      ro.disconnect();
    };
  }, [step]);

  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!card) return;
    const ro = new ResizeObserver(() => setSize({ w: card.offsetWidth, h: card.offsetHeight }));
    ro.observe(card);
    return () => ro.disconnect();
  }, []);

  // Move focus into the card on every step (screen readers announce the dialog label and description), and give it back after.
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    return () => previous?.focus?.({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (!paused) cardRef.current?.focus({ preventScroll: true });
  }, [step, paused]);

  // Capture phase so the reader's own arrow-key page turning doesn't fire underneath.
  useEffect(() => {
    if (paused) return;
    const onKey = (e: KeyboardEvent) => {
      if (hasActionSurface()) return;
      const onControl = e.target instanceof Element && e.target.closest("button, a[href]");
      // Next sits at the end of the card, so the arrow pointing that way moves on in either direction.
      const [forward, backward] =
        getComputedStyle(document.documentElement).direction === "rtl" ? ["ArrowLeft", "ArrowRight"] : ["ArrowRight", "ArrowLeft"];
      const action =
        e.key === forward || (e.key === "Enter" && !onControl) ? "next" : e.key === backward ? "back" : e.key === "Escape" ? "skip" : null;
      if (!action) return;
      e.preventDefault();
      e.stopPropagation();
      act(action);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [act, paused]);

  // A missing target (layout changed mid-tour) falls back to a centred card.
  const hole = target ?? { x: view.w / 2, y: view.h / 2, w: 0, h: 0 };
  const { x, y } = placeCard(target, size, view);
  const box = (r: Rect, style?: React.CSSProperties): React.CSSProperties => ({ left: r.x, top: r.y, width: r.w, height: r.h, ...style });

  return (
    <div className={cn("pointer-events-none fixed inset-0 z-[90]", paused && "invisible")} inert={paused}>
      {/* Four blockers leave the spotlight clickable while the dimmed area swallows clicks. */}
      {target ? (
        <>
          <div className="pointer-events-auto absolute" style={{ left: 0, top: 0, right: 0, height: Math.max(0, hole.y) }} />
          <div className="pointer-events-auto absolute" style={{ left: 0, top: hole.y + hole.h, right: 0, bottom: 0 }} />
          <div className="pointer-events-auto absolute" style={{ left: 0, top: hole.y, width: Math.max(0, hole.x), height: hole.h }} />
          <div className="pointer-events-auto absolute" style={{ left: hole.x + hole.w, top: hole.y, right: 0, height: hole.h }} />
        </>
      ) : (
        <div className="pointer-events-auto absolute inset-0" />
      )}
      <div
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute rounded-xl shadow-[0_0_0_9999px_rgb(0_0_0/0.55)] transition-[left,top,width,height]",
          GLIDE,
        )}
        style={box(hole)}
      />
      <div
        ref={cardRef}
        role="dialog"
        aria-labelledby={titleId}
        aria-describedby={bodyId}
        tabIndex={-1}
        className={cn(
          "pointer-events-auto absolute left-0 top-0 w-[min(320px,calc(100vw-24px))] rounded-xl border border-border bg-surface p-4 shadow-lg outline-none transition-transform",
          GLIDE,
        )}
        style={{ transform: `translate(${x}px, ${y}px)` }}
      >
        <h2 id={titleId} className="font-serif text-[17px] font-medium">
          {step.title}
        </h2>
        <p id={bodyId} className="mt-1 text-[13px] text-muted">
          <span className="sr-only">
            Step {run.index + 1} of {run.steps.length}.{" "}
          </span>
          {stepBody(step, ctx)}
        </p>
        <div className="mt-4 flex items-center gap-1.5" aria-hidden="true">
          {run.steps.map((s, i) => (
            <span key={s.id} className={cn("size-1.5 rounded-full", i === run.index ? "bg-accent" : "bg-border-strong")} />
          ))}
        </div>
        <div className="mt-3 flex items-center gap-2">
          <Button variant="ghost" size="sm" className="-ms-2 max-md:min-h-11" onClick={() => act("skip")}>
            Skip tour
          </Button>
          <div className="ms-auto flex gap-2">
            {run.index > 0 && (
              <Button size="sm" className="max-md:min-h-11" onClick={() => act("back")}>
                Back
              </Button>
            )}
            <Button variant="primary" size="sm" className="max-md:min-h-11" onClick={() => act("next")}>
              {last ? "Done" : "Next"}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function Tour({ pathname }: { pathname: string }) {
  const settingsLoaded = useSettings((s) => s.loaded);
  const tourState = useSettings((s) => s.values["app.tourState"]);
  const readerSeen = useSettings((s) => s.values["app.readerTourSeen"]);
  const libraryLoaded = useLibrary((s) => s.loaded);
  const run = useTour((s) => s.run);
  const welcome = useTour((s) => s.welcome);
  const onReader = pathname.startsWith("/read/");

  useEffect(() => {
    // A failed load leaves an empty list; don't mistake an existing user for a new one.
    if (settingsLoaded && libraryLoaded && !useLibrary.getState().loadFailed)
      useTour.getState().evaluateStartup(useLibrary.getState().documents.length);
  }, [settingsLoaded, libraryLoaded]);

  // A tour belongs to its own screen: leaving it ends it without touching the saved state.
  useEffect(() => {
    if (run && (run.kind === "reader") !== onReader) useTour.setState({ run: null });
  }, [run, onReader]);

  // First book opened after an accepted library tour: wait for the reader chrome, then start.
  useEffect(() => {
    if (!onReader || run || !settingsLoaded || !readerTourDue(tourState, readerSeen)) return;
    const id = pathname.slice("/read/".length);
    let tries = 0;
    const timer = setInterval(() => {
      if (findTarget(["reader-surface"])) {
        clearInterval(timer);
        void useTour.getState().start("reader", useLibrary.getState().byId[id]?.format);
      } else if (++tries > 20) clearInterval(timer);
    }, 300);
    return () => clearInterval(timer);
  }, [onReader, pathname, run, settingsLoaded, tourState, readerSeen]);

  if (run && (run.kind === "reader") === onReader) return <Coach run={run} />;
  return welcome && !onReader ? <Welcome /> : null;
}
