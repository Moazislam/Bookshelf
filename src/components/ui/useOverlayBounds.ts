import { useLayoutEffect, useState, type CSSProperties } from "react";

// A WebView can resize only its visual viewport when the keyboard opens.
export function useOverlayBounds(placement: "dialog" | "sheet", active = true) {
  const [bounds, setBounds] = useState<CSSProperties>();
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    if (!active || !viewport) return;
    const update = () => {
      // Android can report a fractional scale at rest. Ignore transient pinch
      // frames instead of dropping the keyboard inset and jumping to the bottom.
      if (Math.abs(viewport.scale - 1) > 0.01 || viewport.height <= 0) return;
      if (viewport.height >= window.innerHeight - 1) {
        setBounds(undefined);
        return;
      }
      const maxHeight = Math.max(0, viewport.height - 24);
      setBounds(
        placement === "sheet"
          ? { bottom: Math.max(0, window.innerHeight - viewport.offsetTop - viewport.height), maxHeight }
          : { top: viewport.offsetTop + viewport.height / 2, maxHeight },
      );
    };
    update();
    window.addEventListener("resize", update);
    viewport.addEventListener("resize", update);
    viewport.addEventListener("scroll", update);
    return () => {
      window.removeEventListener("resize", update);
      viewport.removeEventListener("resize", update);
      viewport.removeEventListener("scroll", update);
    };
  }, [active, placement]);
  return bounds;
}
