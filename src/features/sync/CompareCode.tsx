import { useEffect, useRef } from "react";
import { Laptop, Smartphone } from "lucide-react";
import { Button, DialogFooter, Spinner } from "@/components/ui";
import type { PairingPrompt } from "@/services/sync";
import { formatPairingCode, isPhonePlatform } from "./helpers";

/** The fallback check: both people see the same six digits. */
export function CompareCode({
  prompt,
  confirmed,
  busy,
  scanning,
  onAnswer,
  onCancel,
}: {
  prompt: PairingPrompt;
  confirmed: boolean;
  busy: boolean;
  /** A QR code is on offer here, and scanning it never asks for digits. */
  scanning: boolean;
  onAnswer: (accept: boolean) => void;
  onCancel: () => void;
}) {
  const noButton = useRef<HTMLButtonElement>(null);
  // Start on the safe choice.
  useEffect(() => noButton.current?.focus(), [prompt.code]);

  const name = <bdi dir="auto">{prompt.deviceName}</bdi>;
  if (confirmed) {
    return (
      <div className="space-y-4 py-2">
        <div role="status" className="flex items-center gap-3 rounded-xl border border-border bg-bg-subtle p-4">
          <Spinner className="size-4 shrink-0 text-accent" />
          <div className="min-w-0 text-[14px] font-medium">Waiting for {name}…</div>
        </div>
        <p className="text-[13px] text-muted">Confirm the same code on {name} to finish connecting.</p>
        <DialogFooter>
          <Button onClick={onCancel}>Cancel</Button>
        </DialogFooter>
      </div>
    );
  }

  const code = formatPairingCode(prompt.code);
  const Icon = isPhonePlatform(prompt.platform) ? Smartphone : Laptop;
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2.5 text-[14px] font-medium">
        <Icon aria-hidden="true" className="size-4 shrink-0 text-muted" />
        <span className="min-w-0 truncate">{name}</span>
      </div>
      <p
        dir="ltr"
        className="rounded-xl border border-border bg-bg-subtle px-4 py-5 text-center font-mono text-3xl font-semibold tracking-[0.2em] tabular-nums"
      >
        <span aria-hidden="true">{code.grouped}</span>
        <span className="sr-only">Code {code.spoken}</span>
      </p>
      <p className="text-[14px] font-medium">Is the same code on {name}?</p>
      <p className="text-[13px] text-muted">
        If the code is different, someone else may be trying to connect, so choose No.
        {scanning && " If you scanned the code, no number appears on your phone, so choose No."}
      </p>
      <DialogFooter>
        <Button ref={noButton} disabled={busy} onClick={() => onAnswer(false)}>
          No
        </Button>
        <Button variant="primary" disabled={busy} onClick={() => onAnswer(true)}>
          Yes, it matches
        </Button>
      </DialogFooter>
    </div>
  );
}
