import { isTypingTarget } from "@/utils";

export function shouldHandleReaderNavigation(event: KeyboardEvent): boolean {
  if (event.defaultPrevented || isTypingTarget(event)) return false;
  return !(event.target instanceof Element && event.target.closest('[role="dialog"]'));
}

export function currentReaderFocus(): HTMLElement | null {
  const focused = document.activeElement;
  return focused instanceof HTMLElement && focused !== document.body ? focused : null;
}

export function restoreReaderFocus(previous: HTMLElement | null, triggerSelector?: string) {
  // An outside click or another dialog may already have taken focus.
  if (currentReaderFocus()) return;
  const trigger = triggerSelector && previous?.matches(triggerSelector)
    ? document.querySelector<HTMLElement>(triggerSelector)
    : null;
  const target = previous?.isConnected ? previous : trigger ?? document.querySelector<HTMLElement>("[data-reader-surface]");
  target?.focus({ preventScroll: true });
}
