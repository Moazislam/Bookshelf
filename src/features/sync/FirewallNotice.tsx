import { useCallback, useEffect, useState } from "react";
import { ShieldAlert } from "lucide-react";
import { Button, Spinner } from "@/components/ui";
import { errorMessage } from "@/services/api";
import { sync } from "@/services/sync";

/** Shown only when Windows really has a rule that blocks this copy of BookShelf. */
export function FirewallNotice() {
  const [blocked, setBlocked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const check = useCallback(
    () =>
      sync
        .firewallBlocked()
        .then(setBlocked)
        .catch((e) => console.warn("Could not check the firewall", e)),
    [],
  );

  // Windows asks about the network in its own window, so look again when this one returns.
  useEffect(() => {
    void check();
    window.addEventListener("focus", check);
    return () => window.removeEventListener("focus", check);
  }, [check]);

  const fix = async () => {
    setBusy(true);
    setError(null);
    try {
      await sync.allowFirewall();
      setBlocked(false);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  if (!blocked) return null;
  return (
    <div role="alert" className="flex items-start gap-3 rounded-xl border border-warning/40 bg-warning/10 p-3.5">
      <ShieldAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-warning" />
      <div className="min-w-0 flex-1 text-[13px]">
        <p className="font-medium">Windows is blocking BookShelf</p>
        <p className="mt-0.5 text-muted">Your phone can&apos;t connect until you allow it. Windows will ask you to confirm.</p>
        {error && <p className="mt-1.5 text-danger">{error}</p>}
      </div>
      <Button size="sm" variant="primary" disabled={busy} onClick={() => void fix()}>
        {busy && <Spinner className="size-3.5" />} Fix it
      </Button>
    </div>
  );
}
