import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { BackPriority, useBackHandler } from "@/hooks/useBackHandler";
import { Button } from "@/components/ui";
import { placeFloatingPanel } from "./readerLayout";

type Hsv = { h: number; s: number; v: number };

export function hsvToHex({ h, s, v }: Hsv): `#${string}` {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
  };
  return `#${[f(5), f(3), f(1)]
    .map((x) =>
      Math.round(x * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

export function hexToHsv(hex: string): Hsv {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  let h = d === 0 ? 0 : max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h = (h * 60 + 360) % 360;
  return { h, s: max ? d / max : 0, v: max };
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const MIN_BRIGHTNESS = 0.35;

function safeAreaInsets() {
  const probe = document.createElement("div");
  probe.style.cssText =
    "position:fixed;visibility:hidden;pointer-events:none;padding:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px)";
  document.body.append(probe);
  const style = getComputedStyle(probe);
  const insets = {
    top: parseFloat(style.paddingTop) || 0,
    right: parseFloat(style.paddingRight) || 0,
    bottom: parseFloat(style.paddingBottom) || 0,
    left: parseFloat(style.paddingLeft) || 0,
  };
  probe.remove();
  return insets;
}

/** Drag handler for a custom control that must not move focus or the text selection. */
function useDrag(update: (event: PointerEvent<HTMLDivElement>) => void) {
  return {
    onPointerDown: (event: PointerEvent<HTMLDivElement>) => {
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      update(event);
    },
    onPointerMove: (event: PointerEvent<HTMLDivElement>) => {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) update(event);
    },
  };
}

/**
 * Hue and saturation on a wheel, brightness on a bar. The panel opens beside the colour
 * dots, above them when there is room, and never takes focus away from the text selection.
 */
export function ColorWheel({
  initial,
  inline = false,
  action = "Highlight",
  onPick,
  onClose,
}: {
  initial: string;
  /** Label of the button that applies the colour. */
  action?: string;
  /** In a scrolling sheet: lay the panel out in the flow instead of floating it. */
  inline?: boolean;
  onPick: (color: `#${string}`) => void;
  onClose: () => void;
}) {
  const [hsv, setHsv] = useState(() => hexToHsv(initial));
  const panel = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ above: boolean; dx: number; dy: number } | null>(null);
  const hex = hsvToHex(hsv);
  useBackHandler(true, onClose, BackPriority.selection + 1);

  useLayoutEffect(() => {
    const el = panel.current;
    if (inline) return;
    const anchor = el?.parentElement?.getBoundingClientRect();
    if (!el || !anchor) return;
    const box = el.getBoundingClientRect();
    // In a short window neither side fits: keep the panel on screen, over the bar if need be,
    // and clear the status bar, cutouts and gesture area of edge-to-edge Android.
    setPlace(placeFloatingPanel(anchor, box, { width: window.innerWidth, height: window.innerHeight }, safeAreaInsets()));
  }, [inline]);

  const wheel = useDrag((event) => {
    const r = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - r.left - r.width / 2;
    const y = event.clientY - r.top - r.height / 2;
    setHsv((c) => ({ ...c, h: ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360, s: clamp(Math.hypot(x, y) / (r.width / 2), 0, 1) }));
  });
  const bar = useDrag((event) => {
    const r = event.currentTarget.getBoundingClientRect();
    const rtl = getComputedStyle(event.currentTarget).direction === "rtl";
    const fromStart = rtl ? r.right - event.clientX : event.clientX - r.left;
    setHsv((c) => ({ ...c, v: clamp(MIN_BRIGHTNESS + (fromStart / r.width) * (1 - MIN_BRIGHTNESS), MIN_BRIGHTNESS, 1) }));
  });

  const onWheelKey = (event: KeyboardEvent) => {
    const step = { ArrowLeft: [-5, 0], ArrowRight: [5, 0], ArrowDown: [0, -0.05], ArrowUp: [0, 0.05] }[event.key];
    if (!step) return;
    event.preventDefault();
    setHsv((c) => ({ ...c, h: (c.h + step[0] + 360) % 360, s: clamp(c.s + step[1], 0, 1) }));
  };
  const onBarKey = (event: KeyboardEvent) => {
    const forward = getComputedStyle(event.currentTarget).direction === "rtl" ? -0.05 : 0.05;
    const step = { ArrowLeft: -forward, ArrowDown: -0.05, ArrowRight: forward, ArrowUp: 0.05 }[event.key];
    if (!step) return;
    event.preventDefault();
    setHsv((c) => ({ ...c, v: clamp(c.v + step, MIN_BRIGHTNESS, 1) }));
  };

  const angle = (hsv.h * Math.PI) / 180;
  return (
    <div
      ref={panel}
      role="dialog"
      aria-label="Custom highlight colour"
      onKeyDown={(event) => event.key === "Escape" && (event.stopPropagation(), onClose())}
      onMouseDown={(event) => event.preventDefault()}
      className={
        inline
          ? "mx-auto mt-2 w-[212px] basis-full select-none rounded-xl border border-border p-3"
          : "absolute left-1/2 z-10 max-h-[calc(100dvh-1rem-env(safe-area-inset-top,0px)-env(safe-area-inset-bottom,0px))] w-[212px] select-none overflow-y-auto overscroll-contain rounded-xl border border-border bg-surface p-3 motion-safe:animate-scale-in"
      }
      style={
        inline
          ? undefined
          : {
              visibility: place ? undefined : "hidden",
              // The shadow falls away from the colour bar; a downward one would dim the dots below.
              boxShadow: `0 ${place?.above === false ? 6 : -6}px 16px -6px rgb(0 0 0 / 0.3)`,
              // `translate`, not `transform`: the entry animation sets transform.
              translate: `calc(-50% + ${place?.dx ?? 0}px) ${place?.dy ?? 0}px`,
              ...(place?.above === false ? { top: "calc(100% + 8px)" } : { bottom: "calc(100% + 8px)" }),
            }
      }
    >
      <div
        {...wheel}
        role="slider"
        tabIndex={0}
        aria-label="Hue and saturation"
        aria-valuetext={hex}
        onKeyDown={onWheelKey}
        className="relative mx-auto size-[186px] touch-none rounded-full outline-none focus-visible:ring-2 focus-visible:ring-accent"
        style={{
          background:
            "radial-gradient(closest-side, #fff, transparent), conic-gradient(from 90deg, #f00, #ff0, #0f0, #0ff, #00f, #f0f, #f00)",
        }}
      >
        <div className="pointer-events-none absolute inset-0 rounded-full bg-black" style={{ opacity: 1 - hsv.v }} />
        <span
          className="pointer-events-none absolute size-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_1px_rgb(0_0_0/0.35)]"
          style={{ left: `${50 + Math.cos(angle) * hsv.s * 50}%`, top: `${50 + Math.sin(angle) * hsv.s * 50}%`, background: hex }}
        />
      </div>
      <div
        {...bar}
        role="slider"
        tabIndex={0}
        aria-label="Brightness"
        aria-valuemin={Math.round(MIN_BRIGHTNESS * 100)}
        aria-valuemax={100}
        aria-valuenow={Math.round(hsv.v * 100)}
        onKeyDown={onBarKey}
        className="relative mt-3 h-6 touch-none rounded-full outline-none focus-visible:ring-2 focus-visible:ring-accent rtl:[--brightness-angle:270deg]"
        style={{
          background: `linear-gradient(var(--brightness-angle,90deg), ${hsvToHex({ ...hsv, v: MIN_BRIGHTNESS })}, ${hsvToHex({ ...hsv, v: 1 })})`,
        }}
      >
        <span
          className="pointer-events-none absolute top-1/2 size-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_1px_rgb(0_0_0/0.35)] rtl:translate-x-1/2"
          style={{ insetInlineStart: `${((hsv.v - MIN_BRIGHTNESS) / (1 - MIN_BRIGHTNESS)) * 100}%`, background: hex }}
        />
      </div>
      <div className="mt-3 flex items-center gap-2">
        <span className="size-7 shrink-0 rounded-full border border-border" style={{ background: hex }} />
        <span dir="ltr" className="font-mono text-[12px] text-muted">
          {hex}
        </span>
        <Button size="sm" className="ms-auto" onClick={() => onPick(hex)}>
          {action}
        </Button>
      </div>
    </div>
  );
}
