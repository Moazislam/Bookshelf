import { RefreshCw, Smartphone, X } from "lucide-react";
import { Button, Tooltip } from "@/components/ui";
import { useSettings } from "@/stores/settings";
import { useSync } from "@/stores/sync";
import { useUI } from "@/stores/ui";
import { cn } from "@/utils";
import { canStartSync, PHONE_ACCESS } from "./helpers";

/** One step into pairing from the sidebar, until a device is paired. */
export function SyncSidebarEntry({ collapsed = false, drawer = false }: { collapsed?: boolean; drawer?: boolean }) {
  const available = useSync((s) => canStartSync(s.status));
  const listens = useSync((s) => Boolean(s.status?.supportsListening));
  const start = useSync((s) => s.startAddingDevice);
  if (!available) return null;

  const label = listens ? "Sync with phone" : "Sync with computer";
  const handleStart = () => {
    if (drawer) useUI.getState().setMobileNavOpen(false);
    void start();
  };
  if (collapsed) {
    return (
      <Tooltip content={label} side="right">
        <button
          type="button"
          onClick={handleStart}
          aria-label={label}
          className="flex h-8 items-center justify-center rounded-md text-muted transition-colors hover:bg-bg-subtle hover:text-fg"
        >
          <Smartphone aria-hidden="true" className="size-4" />
        </button>
      </Tooltip>
    );
  }
  return (
    <button
      type="button"
      onClick={handleStart}
      className={cn(
        "mb-2 flex w-full items-center gap-2 rounded-md px-2 text-start text-[13px] font-medium text-muted transition-colors hover:bg-bg-subtle hover:text-fg",
        drawer ? "min-h-11 active:bg-bg-subtle" : "h-8",
      )}
    >
      <Smartphone aria-hidden="true" className="size-4 shrink-0" />
      <span className="truncate">{label}</span>
    </button>
  );
}

/** The phone's way in, on Home. It goes away once dismissed or paired. */
export function SyncHomeCard() {
  const available = useSync((s) => canStartSync(s.status) && !s.status?.supportsListening);
  const start = useSync((s) => s.startAddingDevice);
  const hidden = useSettings((s) => s.values["sync.cardHidden"]);
  const setSetting = useSettings((s) => s.set);
  if (!available || hidden) return null;

  return (
    <section aria-label="Sync with computer" className="flex items-start gap-3 rounded-xl border border-border bg-surface p-4">
      <RefreshCw aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-accent" />
      <div className="min-w-0 flex-1">
        <p className="text-[14px] font-medium">Use BookShelf on a computer too?</p>
        <p className="mt-0.5 text-[13px] text-muted">Keep your place, highlights and notes the same on both, over your own Wi-Fi.</p>
        <p className="mt-1.5 text-[13px] text-muted">{PHONE_ACCESS}</p>
        <Button className="mt-3 max-md:min-h-11" onClick={() => void start()}>
          Sync with computer
        </Button>
      </div>
      <Button variant="ghost" size="icon" aria-label="Hide sync card" onClick={() => setSetting("sync.cardHidden", true)}>
        <X />
      </Button>
    </section>
  );
}
