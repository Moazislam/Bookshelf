import { useState } from "react";
import { CircleExclamationPoint } from "lucide-react";
import { Button, Spinner } from "@/components/ui";
import { errorMessage } from "@/services/api";
import { useSync } from "@/stores/sync";

export function RestoreChoiceCard() {
  const resolveRestore = useSync((s) => s.resolveRestore);
  const [busy, setBusy] = useState<"merge" | "replace" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const choose = async (choice: "merge" | "replace") => {
    setBusy(choice);
    setError(null);
    try {
      await resolveRestore(choice);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div
      role="region"
      aria-label="Restored library choice"
      className="mb-6 rounded-xl border border-warning/40 bg-warning/10 p-4 shadow-sm"
    >
      <div className="flex items-start gap-2.5">
        <CircleExclamationPoint aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-warning" />
        <div className="min-w-0 flex-1 space-y-3">
          <div>
            <p className="text-[14px] font-medium text-fg">
              This library was restored from a backup. How should your other devices treat it?
            </p>
            <p className="mt-1 text-[13px] text-muted">Nothing syncs until you choose.</p>
          </div>

          <div className="grid gap-2.5 sm:grid-cols-2">
            <div className="flex flex-col justify-between gap-2 rounded-lg border border-border bg-surface p-3">
              <div className="text-[13px] text-muted">Newer changes on other devices win.</div>
              <Button variant="primary" size="sm" disabled={busy !== null} onClick={() => void choose("merge")}>
                {busy === "merge" && <Spinner className="size-3.5" />} Combine with my other devices
              </Button>
            </div>
            <div className="flex flex-col justify-between gap-2 rounded-lg border border-border bg-surface p-3">
              <div className="text-[13px] text-muted">Books and notes that exist only on other devices stay.</div>
              <Button size="sm" disabled={busy !== null} onClick={() => void choose("replace")}>
                {busy === "replace" && <Spinner className="size-3.5" />} Use this library everywhere
              </Button>
            </div>
          </div>

          {error && (
            <p role="alert" className="text-[13px] text-danger">
              {error}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
