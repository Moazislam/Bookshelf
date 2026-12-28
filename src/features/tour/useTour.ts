import { create } from "zustand";
import { isMobile } from "@/services/api";
import { useSettings, type Settings } from "@/stores/settings";
import { filterSteps, STEPS, type TourContext, type TourKind, type TourStep } from "./steps";

type TourState = Settings["app.tourState"];
export type TourOutcome = "done" | "skipped";
export type TourAction = "next" | "back" | "skip";

export interface TourRun {
  kind: TourKind;
  /** Already filtered to the steps whose targets were on screen when the tour began. */
  steps: TourStep[];
  index: number;
}

/** The one place the Next/Back/Skip rules live. `run: null` means the tour is over. */
export function advance(run: TourRun, action: TourAction): { run: TourRun | null; outcome?: TourOutcome } {
  if (action === "skip") return { run: null, outcome: "skipped" };
  if (action === "next") {
    return run.index + 1 < run.steps.length ? { run: { ...run, index: run.index + 1 } } : { run: null, outcome: "done" };
  }
  // Back on the first step closes the tour, which counts as skipping it.
  return run.index > 0 ? { run: { ...run, index: run.index - 1 } } : { run: null, outcome: "skipped" };
}

/** Settings changes once a tour ends. Skipping the reader tour never downgrades a finished library tour. */
export function settingsAfter(kind: TourKind, outcome: TourOutcome): Partial<Settings> {
  if (kind === "reader") return { "app.readerTourSeen": true };
  return { "app.tourState": outcome };
}

/** Existing users (a library already exists on the first launch after upgrading) never see the welcome card. */
export function startupDecision(tourState: TourState, documentCount: number): "welcome" | "skip-silently" | "none" {
  if (tourState !== "new") return "none";
  return documentCount > 0 ? "skip-silently" : "welcome";
}

/** The reader tour only follows a library tour the user accepted, and only once. */
export function readerTourDue(tourState: TourState, readerTourSeen: boolean): boolean {
  return tourState === "done" && !readerTourSeen;
}

export function tourContext(format?: string): TourContext {
  const phone = isMobile() || (typeof window !== "undefined" && !window.matchMedia("(min-width: 48rem)").matches);
  const mac = typeof navigator !== "undefined" && /Mac/i.test(navigator.platform);
  return { mobile: phone, mod: mac ? "⌘" : "Ctrl", format };
}

/** First element for any of the `data-tour` ids that is actually laid out (hidden layouts have no box). */
export function findTarget(targets: string[]): HTMLElement | null {
  for (const id of targets) {
    for (const el of document.querySelectorAll<HTMLElement>(`[data-tour="${id}"]`)) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) return el;
    }
  }
  return null;
}

interface TourStore {
  run: TourRun | null;
  /** Set once per launch when the first-run welcome card should appear. */
  welcome: boolean;
  evaluateStartup: (documentCount: number) => void;
  start: (kind: TourKind, format?: string) => Promise<void>;
  act: (action: TourAction) => void;
  dismissWelcome: () => void;
  /** The welcome card's sample counts as taking the tour, so the reader tour plays inside the sample. */
  sampleOpened: () => void;
}

let evaluated = false;

export const useTour = create<TourStore>((set, get) => ({
  run: null,
  welcome: false,
  evaluateStartup: (documentCount) => {
    if (evaluated) return;
    evaluated = true;
    const settings = useSettings.getState();
    const decision = startupDecision(settings.values["app.tourState"], documentCount);
    if (decision === "skip-silently") settings.set("app.tourState", "skipped");
    else if (decision === "welcome") set({ welcome: true });
  },
  start: async (kind, format) => {
    if (kind === "library") {
      set({ welcome: false });
      // Library targets live in the main shell; leave the reader or settings first.
      const path = window.location.hash.replace(/^#/, "") || "/";
      if (path !== "/" && path !== "/library") {
        window.dispatchEvent(new CustomEvent("bookshelf:navigate", { detail: "/" }));
        await new Promise((r) => setTimeout(r, 200));
      }
    }
    const ctx = tourContext(format);
    const steps = filterSteps(STEPS[kind], ctx, (t) => findTarget(t) !== null);
    if (steps.length) set({ run: { kind, steps, index: 0 } });
  },
  act: (action) => {
    const run = get().run;
    if (!run) return;
    const next = advance(run, action);
    set({ run: next.run });
    if (next.outcome) {
      const changes = settingsAfter(run.kind, next.outcome);
      for (const key of Object.keys(changes) as (keyof Settings)[]) useSettings.getState().set(key, changes[key] as never);
    }
  },
  dismissWelcome: () => {
    set({ welcome: false });
    useSettings.getState().set("app.tourState", "skipped");
  },
  sampleOpened: () => {
    set({ welcome: false });
    rearmReaderTour();
  },
}));

/** Settings → Help. The reader tour needs a book, so it is re-armed and plays on the next open. */
export function replayLibraryTour() {
  void useTour.getState().start("library");
}
export function rearmReaderTour() {
  const s = useSettings.getState();
  if (s.values["app.tourState"] !== "done") s.set("app.tourState", "done");
  s.set("app.readerTourSeen", false);
}
