import { useLayoutEffect, useRef } from "react";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import { cn } from "@/utils";
import { motionTiming } from "@/utils/motion";

/**
 * Subtle vertical roll-in animation when a numeric display changes (inspired by Perplexity 1317191534).
 * Uses a single DOM node so assistive tech never hears duplicate values, and stays static under reduced motion.
 */
export function RollingNumber({ value, className }: { value: string; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const previous = useRef(value);
  const reduced = useReducedMotion();

  useLayoutEffect(() => {
    const el = ref.current;
    const prev = previous.current;
    previous.current = value;
    if (!el || prev === value || reduced || !el.animate) return;
    const timing = motionTiming(el);
    el.getAnimations?.().forEach((a) => a.id === "roll-num" && a.cancel());
    el.animate(
      [
        { opacity: 0.25, transform: "translateY(28%)" },
        { opacity: 1, transform: "none" },
      ],
      { id: "roll-num", duration: Math.min(timing.duration, 160), easing: timing.easing },
    );
  }, [value, reduced]);

  return (
    <span className={cn("inline-block overflow-hidden align-bottom tabular-nums", className)}>
      <span ref={ref} className="inline-block">
        <bdi>{value}</bdi>
      </span>
    </span>
  );
}
