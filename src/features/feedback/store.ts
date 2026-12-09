import { create } from "zustand";
import type { FeedbackKind } from "./feedback";

/** What the user has typed so far. Kept until the email opens, so closing the window by accident loses nothing. */
export interface FeedbackDraft {
  kind: FeedbackKind;
  message: string;
  include: boolean;
}

export const EMPTY_FEEDBACK_DRAFT: FeedbackDraft = { kind: "problem", message: "", include: true };

interface FeedbackState {
  open: boolean;
  draft: FeedbackDraft;
}

// No app imports here: error toasts anywhere (stores included) can open the window without import cycles.
export const useFeedback = create<FeedbackState>(() => ({ open: false, draft: EMPTY_FEEDBACK_DRAFT }));

/** Open the feedback window. A prefill (from an error report) replaces any saved draft. */
export function openFeedback(prefill?: { kind?: FeedbackKind; message?: string }) {
  // Guard against `onClick={openFeedback}`, which would pass a click event as the prefill.
  const valid = prefill && typeof prefill === "object" && !("nativeEvent" in prefill) && !(prefill instanceof Event);
  useFeedback.setState((s) => ({
    open: true,
    draft: valid ? { ...EMPTY_FEEDBACK_DRAFT, ...prefill } : s.draft,
  }));
}

/** Close the window and keep the draft. */
export function closeFeedback() {
  useFeedback.setState({ open: false });
}

export function updateFeedbackDraft(patch: Partial<FeedbackDraft>) {
  useFeedback.setState((s) => ({ draft: { ...s.draft, ...patch } }));
}

/** Called once the email app has opened with the message. */
export function clearFeedbackDraft() {
  useFeedback.setState({ draft: EMPTY_FEEDBACK_DRAFT });
}
