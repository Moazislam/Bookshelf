import { useSyncExternalStore } from "react";

let query: MediaQueryList | undefined;
const motionQuery = () => (query ??= window.matchMedia("(prefers-reduced-motion: reduce)"));
const subscribe = (onChange: () => void) => {
  const media = motionQuery();
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
};

export function useReducedMotion() {
  return useSyncExternalStore(
    subscribe,
    () => motionQuery().matches,
    () => false,
  );
}
