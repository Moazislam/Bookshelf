import { useLayoutEffect, useRef } from "react";

/**
 * Returns `value`, or the last non-empty value once it goes away. Dialogs that unmount their payload on
 * close use it to keep rendering the old content while Radix plays the exit animation.
 */
export function useExitValue<T>(value: T | null | undefined): T | null | undefined {
  const last = useRef(value);
  useLayoutEffect(() => {
    if (value) last.current = value;
  });
  return value || last.current;
}
