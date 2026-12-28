import { useLayoutEffect, useRef } from "react";
import { onBackButtonPress } from "@tauri-apps/api/app";
import { backgroundAndroidTask, isAndroidApp } from "@/services/androidSystem";

export const BackPriority = {
  reader: 0,
  immersive: 1,
  readAloud: 2,
  readerPanel: 3,
  search: 4,
  drawer: 5,
  overlay: 6,
  selection: 7,
} as const;

const handlers: { priority: number; onBack: () => void }[] = [];

export function useBackHandler(active: boolean, onBack: () => void, priority: number = BackPriority.overlay) {
  const callback = useRef(onBack);
  useLayoutEffect(() => {
    callback.current = onBack;
  }, [onBack]);
  useLayoutEffect(() => {
    if (!active || !isAndroidApp()) return;
    const handler = { priority, onBack: () => callback.current() };
    handlers.push(handler);
    return () => {
      handlers.splice(handlers.indexOf(handler), 1);
    };
  }, [active, priority]);
}

function dismissUnmanagedOverlay(priority: number) {
  if (priority > BackPriority.overlay) return false;
  const overlay = Array.from(document.querySelectorAll('[data-state="open"]:is([role="dialog"],[role="menu"])')).at(-1);
  if (!overlay || overlay.hasAttribute("data-back-managed")) return false;
  // Existing dialogs have their own Radix close button. It lets them use the
  // normal dismissal path even when focus is inside an input or another portal.
  const close = overlay.querySelector<HTMLButtonElement>('button[aria-label="Close"]');
  if (close) {
    close.click();
    return true;
  }
  return !document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
}

export async function listenAndroidBack(isHome: () => boolean) {
  if (!isAndroidApp()) return () => {};
  const listener = await onBackButtonPress(({ canGoBack }) => {
    // A newer registration wins between handlers of the same priority.
    const top = handlers.reduce<(typeof handlers)[number] | undefined>(
      (current, handler) => (!current || handler.priority >= current.priority ? handler : current),
      undefined,
    );
    if (dismissUnmanagedOverlay(top?.priority ?? -1)) return;
    if (top) top.onBack();
    else if (!isHome() && canGoBack) window.history.back();
    else backgroundAndroidTask();
  });
  return () => {
    void listener.unregister().catch((e) => console.warn("Could not remove Android back listener", e));
  };
}
