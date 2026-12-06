import { useEffect, useRef } from "react";
import { useReader } from "./store";

/**
 * On touch screens a long-press selects text without a mouseup or pointerup (the pointer is
 * cancelled), and the selection handles can change it afterwards. This calls `capture` once
 * the selection inside `root` has settled. The tap that clears a selection sends no click
 * either, so a selection that collapses also drops the pending one; a tap on a popover
 * button has already run its click by the time the delay ends.
 */
export function useTouchSelection(
  enabled: boolean,
  getRoot: () => HTMLElement | null | undefined,
  capture: (selection: Selection, root: HTMLElement) => void,
) {
  const latest = useRef({ getRoot, capture });
  latest.current = { getRoot, capture };

  useEffect(() => {
    if (!enabled || !window.matchMedia("(pointer: coarse)").matches) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onChange = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const selection = window.getSelection();
        const root = latest.current.getRoot();
        if (!selection || selection.isCollapsed || !selection.rangeCount) {
          if (useReader.getState().selection) useReader.getState().set({ selection: null });
          return;
        }
        if (!root?.contains(selection.anchorNode)) return;
        latest.current.capture(selection, root);
      }, 250);
    };
    // A tap on content that is not selectable (a PDF page outside its text) leaves the
    // selection in place, so the browser's own toolbar and the popover would stay open.
    const onClick = (event: MouseEvent) => {
      const selection = window.getSelection();
      if (selection && !selection.isCollapsed && latest.current.getRoot()?.contains(event.target as Node)) selection.removeAllRanges();
    };
    document.addEventListener("selectionchange", onChange);
    document.addEventListener("click", onClick, true);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("selectionchange", onChange);
      document.removeEventListener("click", onClick, true);
    };
  }, [enabled]);
}
