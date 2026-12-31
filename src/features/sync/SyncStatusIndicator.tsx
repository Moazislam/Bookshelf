import { CircleCheck, CircleExclamationPoint, RefreshCw, TriangleExclamationPoint, WifiOff } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { Tooltip } from "@/components/ui";
import { useSync } from "@/stores/sync";
import { cn } from "@/utils";
import { syncIndicatorState, type SyncIndicatorKind } from "./helpers";

function indicatorMeta(state: SyncIndicatorKind, compact: boolean) {
  switch (state) {
    case "needsYou":
      return {
        label: compact ? "Needs you" : "Sync needs you",
        ariaLabel: "Device sync needs your attention",
        dotClass: "bg-warning",
        emphasise: true,
        icon: <CircleExclamationPoint aria-hidden="true" className="size-3.5 shrink-0 text-warning" />,
      };
    case "syncing":
      return {
        label: "Syncing…",
        ariaLabel: "Device sync: syncing",
        dotClass: null,
        emphasise: false,
        icon: <RefreshCw aria-hidden="true" className="size-3.5 shrink-0 text-accent motion-safe:animate-spin" />,
      };
    case "problem":
      return {
        label: "Sync problem",
        ariaLabel: "Device sync problem",
        dotClass: "bg-danger",
        emphasise: true,
        icon: <TriangleExclamationPoint aria-hidden="true" className="size-3.5 shrink-0 text-danger" />,
      };
    case "notConnected":
      return {
        label: "Not connected",
        ariaLabel: "Device sync: not connected",
        dotClass: null,
        emphasise: false,
        icon: <WifiOff aria-hidden="true" className="size-3.5 shrink-0 text-muted" />,
      };
    case "synced":
      return {
        label: "Synced",
        ariaLabel: "Device sync: synced",
        dotClass: null,
        emphasise: false,
        icon: <CircleCheck aria-hidden="true" className="size-3.5 shrink-0 text-success" />,
      };
  }
}

export function SyncIndicatorBadge({ state }: { state: SyncIndicatorKind }) {
  const meta = indicatorMeta(state, true);
  return (
    <span role="status" aria-live="polite" className="inline-flex items-center gap-1.5 text-[12px] font-medium text-muted">
      {meta.icon}
      <span>{meta.label}</span>
    </span>
  );
}

export function SyncStatusIndicator({ collapsed = false }: { collapsed?: boolean }) {
  const status = useSync((s) => s.status);
  const navigate = useNavigate();
  const state = syncIndicatorState(status);
  if (!state) return null;

  const meta = indicatorMeta(state, false);
  const openDevices = () => navigate("/settings", { state: { section: "devices" } });

  if (collapsed) {
    return (
      <Tooltip content={meta.label} side="right">
        <button
          type="button"
          onClick={openDevices}
          aria-label={meta.ariaLabel}
          className="relative flex h-8 items-center justify-center rounded-md text-muted transition-colors hover:bg-bg-subtle hover:text-fg"
        >
          {meta.icon}
          {meta.dotClass && <span aria-hidden="true" className={cn("absolute end-1.5 top-1.5 size-1.5 rounded-full", meta.dotClass)} />}
        </button>
      </Tooltip>
    );
  }

  return (
    <button
      type="button"
      onClick={openDevices}
      aria-label={meta.ariaLabel}
      className={cn(
        "mb-2 flex h-7 w-full items-center gap-2 rounded-md px-2 text-start text-[12px] font-medium transition-colors hover:bg-bg-subtle",
        meta.emphasise ? "text-fg" : "text-muted hover:text-fg",
      )}
    >
      {meta.icon}
      <span aria-live="polite" className="truncate">
        {meta.label}
      </span>
    </button>
  );
}
