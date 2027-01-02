import { useEffect, useState } from "react";
import { CircleCheck, CircleExclamationPoint, Clock, RefreshCw, TriangleExclamationPoint } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { Tooltip } from "@/components/ui";
import { useSync } from "@/stores/sync";
import { useUI } from "@/stores/ui";
import { cn } from "@/utils";
import { NOTICEABLE_SYNC_MS, syncStatusSummary, type SyncIndicatorKind } from "./helpers";

function indicatorMeta(kind: SyncIndicatorKind, recent = true) {
  switch (kind) {
    case "needsYou":
      return {
        dotClass: "bg-warning",
        emphasise: true,
        icon: <CircleExclamationPoint aria-hidden="true" className="size-3.5 shrink-0 text-warning" />,
      };
    case "syncing":
      return {
        dotClass: null,
        emphasise: false,
        icon: <RefreshCw aria-hidden="true" className="size-3.5 shrink-0 text-accent motion-safe:animate-spin" />,
      };
    case "problem":
      return {
        dotClass: "bg-danger",
        emphasise: true,
        icon: <TriangleExclamationPoint aria-hidden="true" className="size-3.5 shrink-0 text-danger" />,
      };
    case "pending":
    case "waiting":
      return {
        dotClass: null,
        emphasise: false,
        icon: <Clock aria-hidden="true" className="size-3.5 shrink-0 text-muted" />,
      };
    case "synced":
      return {
        dotClass: null,
        emphasise: false,
        icon: <CircleCheck aria-hidden="true" className={cn("size-3.5 shrink-0", recent ? "text-success" : "text-muted")} />,
      };
  }
}

function useLiveNow(status: ReturnType<typeof useSync.getState>["status"]) {
  const [now, setNow] = useState(() => Date.now());
  const hasQuietSync = Boolean(
    status?.enabled &&
    status.peers.some((p) => p.state === "syncing" && !p.manualSync && !p.awaitingRemoteCombine && p.syncStartedAt != null),
  );
  const hasSynced = Boolean(status?.enabled && status.peers.some((p) => p.lastSyncAt != null));

  useEffect(() => {
    if (!hasQuietSync && !hasSynced) return;
    if (hasQuietSync && status) {
      const earliest = status.peers
        .filter((p) => p.state === "syncing" && !p.manualSync && !p.awaitingRemoteCombine && p.syncStartedAt != null)
        .reduce((min, p) => Math.min(min, p.syncStartedAt!), Infinity);
      const wait = Math.max(50, earliest + NOTICEABLE_SYNC_MS - Date.now());
      const timer = setTimeout(() => setNow(Date.now()), wait);
      return () => clearTimeout(timer);
    }
    const interval = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(interval);
  }, [hasQuietSync, hasSynced, status]);

  const latestSync = status?.peers.reduce((max, p) => Math.max(max, p.lastSyncAt ?? 0), 0) ?? 0;
  return Math.max(now, latestSync);
}

export function SyncIndicatorBadge({ state, label }: { state: SyncIndicatorKind; label?: string }) {
  const meta = indicatorMeta(state, state === "synced");
  const fallback =
    state === "needsYou"
      ? "Needs you"
      : state === "syncing"
        ? "Syncing…"
        : state === "problem"
          ? "Sync problem"
          : state === "pending"
            ? "Waiting to sync"
            : state === "waiting"
              ? "Waiting"
              : "Synced";
  const announce = state === "needsYou" || state === "problem" || state === "syncing";
  return (
    <span
      role={announce ? "status" : undefined}
      aria-live={announce ? "polite" : undefined}
      className="inline-flex items-center gap-1.5 text-[12px] font-medium text-muted"
    >
      {meta.icon}
      <span>{label ?? fallback}</span>
    </span>
  );
}

export function SyncStatusIndicator({ collapsed = false, drawer = false }: { collapsed?: boolean; drawer?: boolean }) {
  const status = useSync((s) => s.status);
  const navigate = useNavigate();
  const now = useLiveNow(status);
  const summary = syncStatusSummary(status, now);
  if (!summary) return null;

  const meta = indicatorMeta(summary.kind, summary.recent);
  const openDevices = () => {
    if (drawer) useUI.getState().setMobileNavOpen(false);
    navigate("/settings", { state: { section: "devices" } });
  };

  if (collapsed) {
    return (
      <Tooltip content={summary.detail} side="right">
        <button
          type="button"
          onClick={openDevices}
          aria-label={summary.ariaLabel}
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
      title={summary.detail !== summary.label ? summary.detail : undefined}
      aria-label={summary.ariaLabel}
      className={cn(
        "mb-2 flex w-full items-center gap-2 rounded-md px-2 text-start font-medium transition-colors hover:bg-bg-subtle",
        drawer ? "min-h-11 text-[13px] active:bg-bg-subtle" : "h-7 text-[12px]",
        meta.emphasise ? "text-fg" : "text-muted hover:text-fg",
      )}
    >
      {meta.icon}
      <span aria-live={summary.announce ? "polite" : undefined} className="truncate">
        {drawer ? summary.detail : summary.label}
      </span>
    </button>
  );
}
