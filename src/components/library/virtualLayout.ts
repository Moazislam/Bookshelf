import { useCallback, useLayoutEffect, useState } from "react";

export function useScrollParent() {
  return useCallback(() => document.getElementById("main-scroll"), []);
}

export function useContainerWidth(ref: React.RefObject<HTMLDivElement | null>) {
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    if (!ref.current) return;
    // Populate the first rows before the Router captures a reverse transition.
    setW(ref.current.clientWidth);
    const ro = new ResizeObserver(([e]) => setW(e.contentRect.width));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, [ref]);
  return w;
}
