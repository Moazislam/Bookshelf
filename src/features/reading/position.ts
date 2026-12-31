import { useReader, type ReaderLocation } from "@/features/reading/store";
import { api } from "@/services/api";
import { useLibrary } from "@/stores/library";
import { debounce } from "@/utils";

/** Saving at or past this point finishes a book; the native side uses the same value. */
const END = 0.995;
/** How long after the first location report an opening (or Go) jump keeps adopting the baseline. */
const SETTLING_MS = 1500;
/** PDF locators "page@fraction" within this fraction on the same page count as the same place. */
const PDF_FRACTION_TOLERANCE = 0.002;
const SETTLING_INPUT_EVENTS = ["pointerdown", "touchstart", "wheel", "keydown"] as const;
const PDF_LOCATOR = /^(\d+)@(\d+(?:\.\d+)?)$/;

let pendingWrite: Promise<unknown> | undefined;
let inFlight: { docId: string; locator: string } | undefined;
/**
 * The last position known to be saved (or adopted as the opening baseline) for the open book.
 * `locator: null` means no location has been reported yet during settling.
 */
let committed: { docId: string; locator: string | null } | undefined;
/** The open book has been before its end. One that fits on a single screen is at its end from the start. */
let begun: string | undefined;

interface Settling {
  docId: string;
  reported: boolean;
  timer: ReturnType<typeof setTimeout> | undefined;
  stopListeners: () => void;
}
let settling: Settling | undefined;

function parsePdfLocator(locator: string): { page: number; fraction: number } | null {
  const match = PDF_LOCATOR.exec(locator);
  if (!match) return null;
  const fraction = Number(match[2]);
  return Number.isFinite(fraction) ? { page: Number(match[1]), fraction } : null;
}

function sameLocator(a: string, b: string) {
  if (a === b) return true;
  const pa = parsePdfLocator(a);
  const pb = parsePdfLocator(b);
  return pa !== null && pb !== null && pa.page === pb.page && Math.abs(pa.fraction - pb.fraction) <= PDF_FRACTION_TOLERANCE + 1e-12;
}

function stopSettling() {
  if (!settling) return;
  if (settling.timer !== undefined) clearTimeout(settling.timer);
  settling.stopListeners();
  settling = undefined;
}

function startSettling(docId: string) {
  stopSettling();
  const onInput = () => endPositionSettling();
  const options: AddEventListenerOptions = { capture: true, passive: true };
  if (typeof window !== "undefined") {
    for (const event of SETTLING_INPUT_EVENTS) window.addEventListener(event, onInput, options);
  }
  settling = {
    docId,
    reported: false,
    timer: undefined,
    stopListeners: () => {
      if (typeof window !== "undefined") {
        for (const event of SETTLING_INPUT_EVENTS) window.removeEventListener(event, onInput, true);
      }
    },
  };
}

export function endPositionSettling() {
  if (!settling || !settling.reported) return;
  stopSettling();
}

export function setLoadedReadingPosition(docId: string, locator: string | null, options?: { adoptFirst?: boolean }) {
  saveSoon.cancel();
  stopSettling();
  const adoptFirst = options?.adoptFirst ?? true;
  if (adoptFirst) {
    committed = { docId, locator: null };
    startSettling(docId);
  } else {
    committed = locator === null ? undefined : { docId, locator };
  }
}

export function clearReadingPosition(docId?: string) {
  if (docId === undefined || settling?.docId === docId) stopSettling();
  if (docId === undefined || committed?.docId === docId) committed = undefined;
  if (docId === undefined || begun === docId) begun = undefined;
}

function isSettling(docId: string) {
  return settling?.docId === docId;
}

function isUnchanged(docId: string, locator: string) {
  return committed?.docId === docId && committed.locator !== null && sameLocator(committed.locator, locator);
}

function isInFlight(docId: string, locator: string) {
  return inFlight?.docId === docId && sameLocator(inFlight.locator, locator);
}

function hasOtherInFlight(docId: string, locator: string) {
  return inFlight?.docId === docId && !sameLocator(inFlight.locator, locator);
}

function savePosition(docId: string, locator: string, progress: number) {
  if (isSettling(docId) || (isUnchanged(docId, locator) && !hasOtherInFlight(docId, locator))) return Promise.resolve(false);
  const previous = pendingWrite;
  const target = { docId, locator };
  inFlight = target;
  const write = async () => {
    if (isSettling(docId) || isUnchanged(docId, locator)) return false;
    const finished = await api.saveReadingPosition(docId, locator, progress);
    if (!committed || (committed.docId === docId && committed.locator !== null && !isSettling(docId))) committed = { docId, locator };
    return finished;
  };
  // An older debounced write must finish before the final position can replace it.
  const saved = previous ? previous.catch(() => {}).then(write) : write();
  pendingWrite = saved;
  const clear = () => {
    if (pendingWrite === saved) pendingWrite = undefined;
    if (inFlight === target) inFlight = undefined;
  };
  void saved.then(clear, clear);
  void saved.then(
    (finished) => finished && markFinished(docId),
    () => {},
  );

  const document = useLibrary.getState().byId[docId];
  if (document) useLibrary.getState().upsertDocuments([{ ...document, progress, openedAt: Date.now() }]);
  return saved;
}

function markFinished(docId: string) {
  const document = useLibrary.getState().byId[docId];
  if (document) useLibrary.getState().upsertDocuments([{ ...document, status: "completed" }]);
  const reader = useReader.getState();
  if (reader.doc?.id === docId && begun === docId) reader.set({ finished: true });
}

const saveSoon = debounce((docId: string, locator: string, progress: number) => {
  void savePosition(docId, locator, progress).catch(() => {});
}, 800);

export const scheduleReadingPosition = Object.assign(
  (docId: string, locator: string, progress: number) => {
    if (progress < END) begun = docId;
    if (settling?.docId === docId) {
      committed = { docId, locator };
      if (!settling.reported) {
        settling.reported = true;
        const active = settling;
        active.timer = setTimeout(() => {
          if (settling === active) stopSettling();
        }, SETTLING_MS);
      }
      saveSoon.cancel();
      return;
    }
    if ((isUnchanged(docId, locator) && !hasOtherInFlight(docId, locator)) || isInFlight(docId, locator)) {
      saveSoon.cancel();
      return;
    }
    saveSoon(docId, locator, progress);
  },
  { cancel: saveSoon.cancel },
);

export function watchPositionOnExit(docId: string) {
  // Start fresh for this book until setLoadedReadingPosition or the first save records a baseline.
  if (settling?.docId === docId) stopSettling();
  if (committed?.docId === docId) committed = undefined;
  if (begun === docId) begun = undefined;
  let saved: ReaderLocation | null = null;
  let discarded = false;
  const onUnload = async () => {
    const { doc, location } = useReader.getState();
    saved = null;
    if (doc?.id !== docId || !location) return;
    try {
      await flushReadingPosition(docId);
      saved = location;
    } catch {
      // Allow the following visibility change to retry.
    }
  };
  const onPageHide = (event: PageTransitionEvent) => {
    discarded = !event.persisted;
  };
  const onVisibility = () => {
    if (document.visibilityState !== "hidden") return;
    // Android may send hidden after pagehide. A redundant native reply can
    // then reach the replacement WebView before its bridge is initialized.
    if (discarded && saved && saved === useReader.getState().location) return;
    void flushReadingPosition(docId).catch(() => {});
  };
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("beforeunload", onUnload);
  window.addEventListener("pagehide", onPageHide);
  return () => {
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("beforeunload", onUnload);
    window.removeEventListener("pagehide", onPageHide);
  };
}

export async function flushReadingPosition(docId?: string) {
  saveSoon.cancel();
  let { doc, location } = useReader.getState();
  while (doc && location && (docId === undefined || doc.id === docId)) {
    if (isSettling(doc.id)) break;
    if (isUnchanged(doc.id, location.locator) && !hasOtherInFlight(doc.id, location.locator)) break;
    if (isInFlight(doc.id, location.locator) && pendingWrite) {
      await pendingWrite.catch(() => {});
      const after = useReader.getState();
      if (after.doc === doc && after.location === location && isUnchanged(doc.id, location.locator)) break;
      ({ doc, location } = after);
      continue;
    }
    await savePosition(doc.id, location.locator, location.progress);
    if (docId !== undefined) return;
    const latest = useReader.getState();
    if (latest.doc === doc && latest.location === location) return;
    // A page can turn while the save is in flight.
    saveSoon.cancel();
    ({ doc, location } = latest);
  }
  await pendingWrite;
}
